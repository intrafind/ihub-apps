// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useFilterState } from '../hooks/useFilterState';
import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';
import { DELEGATION_LEVELS, delegationLevelOf } from '../../../../../shared/delegationLevels.js';
import { getLocalizedContent } from '../../../utils/localizeContent';
import AppDetailsPopup from '../../apps/components/AppDetailsPopup';
import Icon from '../../../shared/components/Icon';
import {
  createAdminApp,
  fetchAdminApps,
  fetchAppDependants,
  fetchAppIntegrationStatus,
  getAdminApiErrorMessage,
  makeAdminApiCall,
  reorderApps,
  toggleApps
} from '../../../api/adminApi';
import { fetchUIConfig } from '../../../api';
import { fetchInstalledIntegrations } from '../../../api/integrationsAdminApi';
import AppMigrationWarnings from '../components/integrations/AppMigrationWarnings';
import { appMigrationWarnings } from '../components/integrations/appMigrationWarningRules';
import { buildPath } from '../../../utils/runtimeBasePath';
import { usePlatformConfig } from '../../../shared/contexts/PlatformConfigContext';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import { useConfirmAction } from '../hooks/useConfirmAction';
import { buildBulkToggleConfirm, chunkIdsForPath } from '../utils/bulkToggleConfirm';
import { deleteConfirmText } from '../utils/confirmText';
import { appDeleteConsequences, deleteWithHistoryMessage } from '../utils/deleteDependants';
import ReorderableList from '../components/ReorderableList';
import AdminSaveBar from '../components/AdminSaveBar';
import UnsavedChangesDialog from '../components/UnsavedChangesDialog';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import { DataTable, SearchInput, FilterSelect } from '../components/data-table';
import UploadConfigButton from '../components/UploadConfigButton';
import AdminLoadError from '../components/AdminLoadError';
import { ALL_INTEGRATIONS_KEY } from '../../../../../shared/appWildcards.js';
import { useOptionalAuth } from '../../../shared/contexts/authContextValue';
import Tabs from '../../../shared/components/Tabs';
import AdminUserAppsTab, { useWaitingUserAppCount } from '../components/AdminUserAppsTab';
import { SaveSectionsBar, SaveSectionsProvider } from '../components/SaveSections';
import WaitingAppsNotice from '../components/WaitingAppsNotice';
import DocsLink from '../components/DocsLink';
import {
  APP_FALLBACK_CATEGORY,
  categoryChips,
  categoryDisplay,
  effectiveCategory
} from '../utils/listCategories';

/** The tabs of the page, as `?tab=` names them. */
const APPS_TAB = 'apps';
const PERSONAL_TAB = 'personal';

function AppNameCell({ app, currentLanguage }) {
  return (
    <div className="flex items-center">
      <div className="shrink-0 h-10 w-10">
        <div
          className="h-10 w-10 rounded-full flex items-center justify-center text-white font-bold"
          style={{ backgroundColor: app.color || '#6B7280' }}
        >
          {getLocalizedContent(app.name, currentLanguage).charAt(0).toUpperCase()}
        </div>
      </div>
      <div className="ml-3 min-w-0">
        <div className="text-sm font-medium text-gray-900 dark:text-gray-100 truncate">
          {getLocalizedContent(app.name, currentLanguage)}
        </div>
        <div className="text-xs text-gray-500 dark:text-gray-400 truncate">{app.id}</div>
      </div>
    </div>
  );
}

/** The key of "any web search engine" in the integration status (`type:<type>`). */
const WEB_SEARCH_TYPE_KEY = 'type:web-search';

/** The key of "iFinder's search page is switched on" (server: `IFINDER_SEARCH_PAGE_KEY`). */
const IFINDER_SEARCH_PAGE_KEY = 'ifinder:search-page';

/** Names of the integrations an app can require, as shown to admins: [i18n key, English]. */
const INTEGRATION_NAMES = {
  [WEB_SEARCH_TYPE_KEY]: ['admin.apps.missingWebSearchEngine', 'A web search engine'],
  jira: ['admin.apps.integrationNames.jira', 'Jira integration'],
  ifinder: ['admin.apps.integrationNames.ifinder', 'iFinder integration'],
  iassistant: ['admin.apps.integrationNames.iassistant', 'iAssistant integration'],
  [IFINDER_SEARCH_PAGE_KEY]: [
    'admin.apps.integrationNames.ifinderSearchPage',
    'iFinder search page'
  ],
  'type:people-directory': [
    'admin.apps.integrationNames.peopleDirectories',
    'People directories (any installation)'
  ],
  'com.intrafind/ldap-directory': [
    'admin.apps.integrationNames.ldapDirectory',
    'People directory (LDAP) (any installation)'
  ],
  'com.intrafind/ldap-browser': [
    'admin.apps.integrationNames.ldapBrowser',
    'LDAP browser (any installation)'
  ]
};

/**
 * The features an app requires (`requiredFeatures`) that are off, by name. An
 * id no feature has counts as off and is shown as it is.
 *
 * @param {Object} app - App config.
 * @param {Object[]} [features] - The platform's resolved `features`.
 * @param {string} language - Current language.
 * @returns {string[]} Names of the required features that are off.
 */
function missingFeatureNames(app, features, language) {
  if (!Array.isArray(app.requiredFeatures) || !Array.isArray(features)) return [];
  return app.requiredFeatures.flatMap(id => {
    const feature = features.find(entry => entry.id === id);
    if (!feature) return [id];
    if (feature.enabled !== false) return [];
    return [getLocalizedContent(feature.name, language) || feature.id];
  });
}

/**
 * The integrations an app's bindings (`app.integrations`) require. Optional
 * bindings (`required: false`) never hide the app (missingAppIntegrations); a
 * key may be a definition id: the status map lists definitions too.
 * iAssistant runs on the iFinder connection; the server hides the app while
 * that installation is off (missingAppIntegrations), so it is required too.
 *
 * @param {Object} app - App config.
 * @returns {string[]} Installation or definition ids.
 */
function requiredBindingIds(app) {
  const bindings = app.integrations && typeof app.integrations === 'object' ? app.integrations : {};
  // `"*"` (every integration) binds whatever is installed: never required.
  const bound = Object.keys(bindings).filter(
    id => id !== ALL_INTEGRATIONS_KEY && bindings[id]?.required !== false
  );
  const connection = bound.includes('iassistant') ? ['ifinder'] : [];
  return [...bound, ...connection];
}

/**
 * The web search engine an app requires. Web search hides the app only when
 * the app says it is required, and then while its engine is off: any engine
 * for Auto (`type:web-search`), the named one otherwise (server:
 * `integrationRegistry.requiredWebSearchKey`).
 *
 * @param {Object} app - App config.
 * @returns {string[]} The engine's id or `type:web-search`; empty when not required.
 */
function requiredWebSearchIds(app) {
  if (!app.websearch?.enabled || app.websearch.required !== true) return [];
  const engine = app.websearch.provider;
  return [engine && engine !== 'auto' ? engine : WEB_SEARCH_TYPE_KEY];
}

/**
 * The name an admin sees for a required integration that is off: its name
 * from {@link INTEGRATION_NAMES}, or the id as it is.
 *
 * @param {string} id - Installation or definition id, or a `type:<type>` key.
 * @param {Function} t - Translator.
 * @returns {string}
 */
function integrationDisplayName(id, t) {
  const known = INTEGRATION_NAMES[id];
  if (known) return t(known[0], known[1]);
  return t('admin.apps.missingInstalledIntegration', {
    defaultValue: 'Installed integration "{{id}}"',
    id
  });
}

/**
 * The integrations an app requires (its bindings and its web search engine)
 * that are off, by name, each name once.
 *
 * @param {Object} app - App config.
 * @param {Object} integrationStatus - Integration ids with whether they are on.
 * @param {Function} t - Translator.
 * @returns {string[]} Names of the required integrations that are off.
 */
function missingIntegrationNames(app, integrationStatus, t) {
  const required = new Set([
    ...requiredBindingIds(app),
    ...requiredWebSearchIds(app),
    ...(app.type === 'document-search' ? [IFINDER_SEARCH_PAGE_KEY] : [])
  ]);
  const names = [...required]
    .filter(id => integrationStatus[id] !== true)
    .map(id => integrationDisplayName(id, t));
  return [...new Set(names)];
}

/**
 * The features (`requiredFeatures`) and integrations (every installation or
 * definition bound under `app.integrations`) an app requires that
 * are off, by name. While one is off, users do not get the app, even though it
 * is enabled. An id nothing defines (a typo, an uninstalled integration)
 * counts as off and is shown as it is.
 *
 * @param {Object} app - App config.
 * @param {Object} [platformConfig] - Platform config with its resolved `features`.
 * @param {Object} [integrationStatus] - Integration ids with whether they are on
 *   (`GET /admin/apps/integration-status`). Unknown until loaded: nothing is flagged then.
 * @param {string} language - Current language.
 * @param {Function} t - Translator.
 * @returns {string[]} Names of the required features and integrations that are off.
 */
function missingRequirements(app, platformConfig, integrationStatus, language, t) {
  const missingFeatures = missingFeatureNames(app, platformConfig?.features, language);
  if (!integrationStatus) return missingFeatures;
  return [...missingFeatures, ...missingIntegrationNames(app, integrationStatus, t)];
}

/** The ids of the apps in the order the reorder draft shows, or the order it started with. */
function draftIdsOf(orderDraft, orderStart) {
  return orderDraft ? orderDraft.map(app => app.id) : orderStart;
}

/** With tabs, the list is the panel of the "Apps" tab; a content admin gets no tabs. */
function appsPanelPropsFor(isFullAdmin) {
  return isFullAdmin
    ? { role: 'tabpanel', id: `tabpanel-${APPS_TAB}`, 'aria-labelledby': `tab-${APPS_TAB}` }
    : {};
}

function AdminAppsPage() {
  const { t, i18n } = useTranslation();
  const currentLanguage = i18n.language;
  const navigate = useNavigate();
  const { platformConfig } = usePlatformConfig();
  const [apps, setApps] = useState([]);
  const [integrationStatus, setIntegrationStatus] = useState(null);
  // The installations with their migration logs, for the warnings a definition
  // migration left on an app (an action it was bound to removed); [] when unknown.
  const [installedIntegrations, setInstalledIntegrations] = useState([]);
  const [loading, setLoading] = useState(true);
  // `error`: a failed action (save, toggle, upload). `loadError`: the list could not be
  // loaded; the table then shows it with Retry instead of the empty state.
  const [error, setError] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [searchTerm, setSearchTerm] = useFilterState('q', '');
  const [filterEnabled, setFilterEnabled] = useFilterState('enabled', 'all');
  const [selectedCategory, setSelectedCategory] = useFilterState('category', 'all');
  // How much an app hands to sub-agents: a column and a filter while the feature is on.
  const subAgentsOn = useFeatureFlags().isEnabled('subAgents', false);
  const [storedDelegation, setFilterDelegation] = useFilterState('delegation', 'all');
  const filterDelegation =
    subAgentsOn && DELEGATION_LEVELS.includes(storedDelegation) ? storedDelegation : 'all';
  const [selectedApp, setSelectedApp] = useState(null);
  const [showAppDetails, setShowAppDetails] = useState(false);
  const [uiConfig, setUiConfig] = useState(null);
  const [uploading, setUploading] = useState(false);
  const { requestConfirm, dialogProps: confirmDialogProps } = useConfirmAction();
  // Reorder mode replaces the table with a draggable list; `orderDraft` holds
  // the pending order until it is saved, so cancelling changes nothing.
  const [orderDraft, setOrderDraft] = useState(null);
  // The ids in the order the draft started with: what Discard restores and what the
  // bar and the leave-guard compare against.
  const [orderStart, setOrderStart] = useState(null);
  const [savingOrder, setSavingOrder] = useState(false);
  const draftIds = draftIdsOf(orderDraft, orderStart);
  const { blocker, markSaved, isDirty: orderDirty } = useUnsavedChanges(orderStart, draftIds);
  // The tab "Personal apps" is for full admins, whether or not the feature is
  // on. A content admin gets the page without tabs.
  const user = useOptionalAuth()?.user;
  const isFullAdmin = Boolean(user?.isAdmin || user?.permissions?.adminAccess);
  const [tabParam, setTabParam] = useFilterState('tab', APPS_TAB);
  const showPersonal = isFullAdmin && tabParam === PERSONAL_TAB;
  // The personal-apps tab stays mounted (hidden) once opened: its unsaved settings, and the page's
  // save bar and leave-guard that carry them, survive a switch to the apps tab.
  const [personalOpened, setPersonalOpened] = useState(false);
  if (showPersonal && !personalOpened) setPersonalOpened(true);
  // Raised after the list publishes, unpublishes or deletes apps: the line
  // about waiting apps and the count on the tab then read the list again.
  const [waitingRefresh, setWaitingRefresh] = useState(0);
  const refreshWaiting = () => setWaitingRefresh(value => value + 1);
  const [waitingCount, setWaitingCount] = useWaitingUserAppCount(isFullAdmin, waitingRefresh);
  // With tabs, today's page is the panel of the "Apps" tab.
  const appsPanelProps = appsPanelPropsFor(isFullAdmin);

  useEffect(() => {
    void loadApps();
    void loadUIConfig();
  }, []);

  const loadUIConfig = async () => {
    try {
      const config = await fetchUIConfig();
      setUiConfig(config);
    } catch (err) {
      console.error('Failed to load UI config:', err);
    }
  };

  const loadApps = async () => {
    try {
      setLoading(true);
      const [data, status, installed] = await Promise.all([
        fetchAdminApps(),
        // The marker is a hint: the list is useful without it
        fetchAppIntegrationStatus().catch(() => null),
        // So are the migration warnings
        fetchInstalledIntegrations().catch(() => null)
      ]);
      setApps(data);
      setIntegrationStatus(status);
      setInstalledIntegrations(Array.isArray(installed?.items) ? installed.items : []);
      setLoadError(null);
    } catch (err) {
      // The apps loaded before (if any) stay listed below the error.
      setLoadError(getAdminApiErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  // The order the apps browser, the start page and the sidebar rank by:
  // `order` ascending, unset last, then by name so the list never jitters.
  const byDisplayOrder = (a, b) => {
    const orderA = a.order ?? Infinity;
    const orderB = b.order ?? Infinity;
    if (orderA !== orderB) return orderA - orderB;
    return getLocalizedContent(a.name, currentLanguage).localeCompare(
      getLocalizedContent(b.name, currentLanguage)
    );
  };

  // Reordering renumbers every app, so it deliberately ignores the filters —
  // saving a filtered subset would leave the apps outside it with stale numbers.
  const startReordering = () => {
    setError(null);
    const sorted = [...apps].sort(byDisplayOrder);
    setOrderStart(sorted.map(app => app.id));
    setOrderDraft(sorted);
  };

  const leaveReordering = () => {
    setOrderDraft(null);
    setOrderStart(null);
  };

  /** Back to the order the list was opened with; stays in reorder mode. */
  const discardOrder = () => {
    setError(null);
    setOrderDraft(previous => {
      if (!previous || !orderStart) return previous;
      const byId = new Map(previous.map(app => [app.id, app]));
      return orderStart.map(id => byId.get(id)).filter(Boolean);
    });
  };

  const saveOrder = async () => {
    if (!orderDraft || orderDraft.length === 0) return;
    try {
      setSavingOrder(true);
      setError(null);
      await reorderApps(orderDraft.map(app => app.id));
      markSaved();
      leaveReordering();
      await loadApps();
    } catch (err) {
      setError(getAdminApiErrorMessage(err));
    } finally {
      setSavingOrder(false);
    }
  };

  const toggleApp = async appId => {
    try {
      // The batch route sets the state it is told: flip from what the list shows.
      const enabled = !apps.find(app => app.id === appId)?.enabled;
      await toggleApps(appId, enabled);
      setApps(prev => prev.map(app => (app.id === appId ? { ...app, enabled } : app)));
      refreshWaiting();
    } catch (err) {
      setError(getAdminApiErrorMessage(err));
    }
  };

  /**
   * Opens the delete dialog once the server said what names the app (prompts,
   * apps that inherit from it, workflows, groups), so the dialog can list it.
   * A failed check still opens the dialog, which says so.
   */
  const deleteApp = async app => {
    const dependants = await fetchAppDependants(app.id).catch(() => null);
    requestConfirm({
      ...deleteConfirmText({
        typeKey: 'app',
        typeFallback: 'app',
        name: getLocalizedContent(app.name, currentLanguage) || app.id,
        t,
        message: deleteWithHistoryMessage({ type: 'app', path: `/admin/apps/${app.id}`, t })
      }),
      consequences: appDeleteConsequences(dependants, { t, language: currentLanguage }),
      action: async () => {
        await makeAdminApiCall(`/admin/apps/${app.id}`, { method: 'DELETE' });
        setApps(prev => prev.filter(item => item.id !== app.id));
        refreshWaiting();
      }
    });
  };

  // The search as it filters: a term of only spaces does not narrow the list.
  const query = searchTerm.trim().toLowerCase();
  const filteredApps = apps.filter(app => {
    const matchesSearch =
      getLocalizedContent(app.name, currentLanguage).toLowerCase().includes(query) ||
      getLocalizedContent(app.description, currentLanguage).toLowerCase().includes(query) ||
      app.id.toLowerCase().includes(query);

    const matchesFilter =
      filterEnabled === 'all' ||
      (filterEnabled === 'enabled' && app.enabled) ||
      (filterEnabled === 'disabled' && !app.enabled);

    const matchesCategory =
      selectedCategory === 'all' ||
      effectiveCategory(app, APP_FALLBACK_CATEGORY) === selectedCategory;

    const matchesDelegation =
      filterDelegation === 'all' || delegationLevelOf(app) === filterDelegation;

    return matchesSearch && matchesFilter && matchesCategory && matchesDelegation;
  });

  // Any narrowed view: the bulk actions then cover the rows shown and say so.
  const isFiltered =
    query !== '' ||
    filterEnabled !== 'all' ||
    selectedCategory !== 'all' ||
    filterDelegation !== 'all';

  /**
   * The label of a bulk action: "Publish all", or "Publish shown" while a
   * filter narrows the list.
   *
   * @param {boolean} publish
   * @returns {string}
   */
  const bulkLabel = publish => {
    if (isFiltered) {
      return t(publish ? 'admin.apps.list.publishShown' : 'admin.apps.list.unpublishShown');
    }
    return t(publish ? 'admin.apps.list.publishAll' : 'admin.apps.list.unpublishAll');
  };

  /**
   * "Publish all" / "Unpublish all" change what users see, and an unpublished
   * app may be an unfinished one. So the confirmation names every app that
   * changes, and the request carries exactly those IDs, never `*`: an app
   * another author created in the meantime is not touched. With a filter
   * active the action covers the rows shown.
   *
   * @param {boolean} publish - Target state.
   */
  const confirmToggleAll = publish => {
    const label = bulkLabel(publish);
    const { affected, ...confirmation } = buildBulkToggleConfirm({
      items: isFiltered ? filteredApps : apps,
      enable: publish,
      itemsLabel: t('admin.confirm.plural.apps', 'apps'),
      getName: app => getLocalizedContent(app.name, currentLanguage) || app.id,
      t,
      wording: {
        title: label,
        confirmLabel: label,
        message: count =>
          t(publish ? 'admin.apps.list.publishConfirm' : 'admin.apps.list.unpublishConfirm', {
            count
          }),
        nothingToChange: t(
          publish ? 'admin.apps.list.nothingToPublish' : 'admin.apps.list.nothingToUnpublish'
        )
      }
    });
    const ids = affected.map(app => app.id);
    requestConfirm({
      ...confirmation,
      action: async () => {
        // One request per part: every ID in one path is too long for a large
        // installation. The list follows each part, so it matches the server
        // when a later part fails.
        try {
          for (const part of chunkIdsForPath(ids)) {
            await toggleApps(part, publish);
            setApps(prev =>
              prev.map(app => (part.includes(app.id) ? { ...app, enabled: publish } : app))
            );
          }
        } finally {
          // Also after a failed later part: the earlier parts were changed.
          refreshWaiting();
        }
      }
    });
  };

  // Every way to start an app is one page; a copy names its source in the URL.
  const handleCreateApp = () => navigate('/admin/apps/new');

  const handleDuplicateApp = app => navigate(`/admin/apps/new?from=${encodeURIComponent(app.id)}`);

  const downloadAppConfig = async appId => {
    try {
      const response = await makeAdminApiCall(`/admin/apps/${appId}`);
      const app = response.data;
      const configData = JSON.stringify(app, null, 2);
      const blob = new Blob([configData], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `app-${appId}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(t('admin.apps.downloadError', { error: getAdminApiErrorMessage(err) }));
    }
  };

  const handleUploadConfig = async event => {
    const file = event.target.files[0];
    if (!file) return;
    if (!file.name.endsWith('.json')) {
      setError(t('admin.common.selectJsonFile', 'Please select a JSON file'));
      return;
    }
    setUploading(true);
    let appConfig;
    try {
      const fileContent = await file.text();
      appConfig = JSON.parse(fileContent);
      if (!appConfig.id || !appConfig.name || !appConfig.description) {
        throw new Error('Invalid app config: missing required fields (id, name, description)');
      }
      // The file is stored as it is, with the `enabled` value it carries.
      await createAdminApp(appConfig, { origin: 'upload' });
      await loadApps();
      event.target.value = '';
    } catch (err) {
      if (getAdminApiErrorMessage(err).includes('already exists')) {
        setError(t('admin.apps.uploadExists', { id: appConfig?.id || 'unknown' }));
      } else if (err instanceof SyntaxError) {
        setError(t('admin.common.invalidJsonFile', 'Invalid JSON file format'));
      } else {
        setError(t('admin.apps.uploadError', { error: getAdminApiErrorMessage(err) }));
      }
    } finally {
      setUploading(false);
    }
  };

  /** The category the app is listed under; its own or the end-user list's fallback. */
  const getCategory = app =>
    categoryDisplay(app, uiConfig?.appsList?.categories?.list, APP_FALLBACK_CATEGORY, name =>
      getLocalizedContent(name, currentLanguage)
    );

  /**
   * What the table says when it has no row: that there is no app yet and what
   * an app is, that the search matched nothing, or that the filters did.
   */
  const emptyText = (() => {
    if (apps.length === 0) {
      return { title: t('admin.apps.empty.title'), description: t('admin.apps.empty.body') };
    }
    if (searchTerm.trim() !== '') {
      return { title: t('admin.apps.list.noMatch', { query: searchTerm.trim() }) };
    }
    return {
      title: t('admin.apps.noApps', 'No apps found'),
      description: t(
        'admin.apps.noAppsDescription',
        'Try adjusting your search or filter criteria.'
      )
    };
  })();

  const columns = [
    {
      key: 'app',
      header: t('admin.apps.table.app', 'App'),
      sortable: true,
      sortAccessor: app => getLocalizedContent(app.name, currentLanguage),
      render: app => <AppNameCell app={app} currentLanguage={currentLanguage} />
    },
    {
      key: 'category',
      header: t('admin.apps.table.category', 'Category'),
      sortable: true,
      sortAccessor: app => getCategory(app).label,
      hideBelow: 'md',
      render: app => {
        const category = getCategory(app);
        return category.isFallback ? (
          <span
            className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200"
            title={t('admin.apps.table.categoryFallback', {
              defaultValue: 'No category set: listed under {{category}}',
              category: category.label
            })}
          >
            {category.label}
          </span>
        ) : (
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-indigo-100 dark:bg-indigo-900/50 text-indigo-800 dark:text-indigo-300">
            {category.label}
          </span>
        );
      }
    },
    {
      key: 'status',
      header: t('admin.apps.table.status', 'Status'),
      sortable: true,
      sortAccessor: app => (app.enabled ? 1 : 0),
      render: app => {
        const missing = app.enabled
          ? missingRequirements(app, platformConfig, integrationStatus, currentLanguage, t)
          : [];
        return (
          <div className="flex flex-col items-start gap-1">
            <span
              className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${
                app.enabled
                  ? 'bg-green-100 dark:bg-green-900/50 text-green-800 dark:text-green-300'
                  : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200'
              }`}
            >
              {app.enabled ? t('admin.apps.status.published') : t('admin.apps.status.notPublished')}
            </span>
            {missing.length > 0 && (
              <span className="text-xs text-amber-700 dark:text-amber-400">
                {t('admin.apps.status.hiddenUntilFeature', {
                  defaultValue: 'Hidden from users until {{features}} is on',
                  features: missing.join(', ')
                })}
              </span>
            )}
            <AppMigrationWarnings
              warnings={appMigrationWarnings(installedIntegrations, app)}
              compact
            />
          </div>
        );
      }
    },
    ...(subAgentsOn
      ? [
          {
            key: 'delegation',
            header: t('admin.apps.table.delegation', 'Sub-agents'),
            sortable: true,
            sortAccessor: app => DELEGATION_LEVELS.indexOf(delegationLevelOf(app)),
            hideBelow: 'lg',
            render: app => {
              const level = delegationLevelOf(app);
              return (
                <span
                  className={`text-sm ${level === 'off' ? 'text-fg-muted' : 'text-fg'}`}
                  data-testid={`app-delegation-${app.id}`}
                >
                  {t(`admin.apps.delegationLevel.${level}`)}
                </span>
              );
            }
          }
        ]
      : []),
    {
      key: 'order',
      header: t('admin.apps.table.order', 'Order'),
      sortable: true,
      hideBelow: 'lg',
      align: 'right',
      render: app => app.order ?? t('common.notAvailable', 'N/A')
    },
    {
      key: 'preferredModel',
      header: t('admin.apps.table.model', 'Model'),
      hideBelow: 'lg',
      // Without a preferred model the app runs on the installation's default model.
      render: app =>
        app.preferredModel || (
          <span className="text-gray-600 dark:text-gray-400">
            {t('admin.apps.table.defaultModel', 'Default model')}
          </span>
        )
    }
  ];

  const actions = [
    {
      // A new tab keeps the admin list (filters, scroll) where it was. An app
      // that is not published is not in the users' app list; it is tried in
      // the editor's test chat.
      id: 'open',
      label: t('admin.apps.openApp', 'Open app'),
      title: app => {
        if (app.enabled === false) {
          return t('admin.apps.list.openNotPublishedHint');
        }
        const missing = missingRequirements(
          app,
          platformConfig,
          integrationStatus,
          currentLanguage,
          t
        );
        return missing.length > 0
          ? t('admin.apps.openMissingFeaturesHint', {
              defaultValue: 'Turn on {{features}} to open it',
              features: missing.join(', ')
            })
          : t('admin.apps.openAppHint', 'Open the app in a new tab');
      },
      icon: 'external-link',
      priority: 'primary',
      href: app => buildPath(`/apps/${encodeURIComponent(app.id)}`),
      target: '_blank',
      // Users (and so the chat UI) do not get an app whose features are off.
      disabled: app =>
        app.enabled === false ||
        missingRequirements(app, platformConfig, integrationStatus, currentLanguage, t).length > 0
    },
    {
      id: 'edit',
      label: t('admin.apps.actions.edit', 'Edit'),
      icon: 'pencil',
      priority: 'primary',
      onClick: app => navigate(`/admin/apps/${app.id}`)
    },
    {
      id: 'toggle',
      label: t('admin.apps.actions.toggle'),
      icon: 'eye',
      priority: 'primary',
      onClick: app => toggleApp(app.id)
    },
    {
      id: 'duplicate',
      label: t('admin.apps.list.duplicate'),
      icon: 'copy',
      onClick: app => handleDuplicateApp(app)
    },
    {
      id: 'download',
      label: t('admin.apps.actions.download', 'Download Config'),
      icon: 'download',
      onClick: app => downloadAppConfig(app.id)
    },
    {
      id: 'delete',
      label: t('admin.apps.actions.delete', 'Delete'),
      icon: 'trash',
      destructive: true,
      onClick: app => deleteApp(app)
    }
  ];

  return (
    <SaveSectionsProvider>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="sm:flex sm:items-center">
          <div className="sm:flex-auto">
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-semibold text-gray-900 dark:text-gray-100">
                {t('admin.apps.title')}
              </h1>
              <DocsLink topic="apps" />
            </div>
            <p className="mt-2 text-sm text-gray-700 dark:text-gray-300">
              {t('admin.apps.subtitle')}
            </p>
          </div>
          {!showPersonal && (
            <div className="mt-4 sm:mt-0 sm:ml-16 sm:flex-none">
              <div className="flex flex-wrap gap-2">
                {orderDraft ? (
                  // Saving is the bar at the bottom, which shows once the order changed.
                  <button
                    type="button"
                    className="inline-flex items-center justify-center rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-200 shadow-xs hover:bg-gray-50 dark:hover:bg-gray-600 disabled:opacity-50 disabled:cursor-not-allowed"
                    onClick={leaveReordering}
                    disabled={savingOrder}
                  >
                    {orderDirty
                      ? t('common.cancel', 'Cancel')
                      : t('admin.apps.doneReordering', 'Done')}
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="inline-flex items-center justify-center rounded-md border border-transparent bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-xs hover:bg-indigo-700 focus:outline-hidden focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 sm:w-auto"
                      onClick={handleCreateApp}
                    >
                      <Icon name="plus" className="h-4 w-4 mr-2" />
                      {t('admin.apps.createApp')}
                    </button>
                    <UploadConfigButton
                      onChange={handleUploadConfig}
                      uploading={uploading}
                      uploadingLabel={t('admin.apps.uploading', 'Uploading...')}
                      label={t('admin.apps.list.uploadConfig')}
                    />
                    <button
                      type="button"
                      className="inline-flex items-center justify-center rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 px-3 py-2 text-sm font-medium text-gray-700 dark:text-gray-200 shadow-xs hover:bg-gray-50 dark:hover:bg-gray-600"
                      onClick={() => confirmToggleAll(true)}
                    >
                      {bulkLabel(true)}
                    </button>
                    <button
                      type="button"
                      className="inline-flex items-center justify-center rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 px-3 py-2 text-sm font-medium text-gray-700 dark:text-gray-200 shadow-xs hover:bg-gray-50 dark:hover:bg-gray-600"
                      onClick={() => confirmToggleAll(false)}
                    >
                      {bulkLabel(false)}
                    </button>
                    <button
                      type="button"
                      className="inline-flex items-center justify-center rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 px-3 py-2 text-sm font-medium text-gray-700 dark:text-gray-200 shadow-xs hover:bg-gray-50 dark:hover:bg-gray-600 disabled:opacity-50 disabled:cursor-not-allowed"
                      onClick={startReordering}
                      disabled={loading || apps.length === 0}
                    >
                      <Icon name="menu" className="h-4 w-4 mr-2" />
                      {t('admin.apps.reorder', 'Reorder')}
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        {isFullAdmin && (
          <div className="mt-6">
            <Tabs
              ariaLabel={t('admin.apps.title')}
              activeId={showPersonal ? PERSONAL_TAB : APPS_TAB}
              onChange={setTabParam}
              tabs={[
                { id: APPS_TAB, label: t('admin.apps.title') },
                {
                  id: PERSONAL_TAB,
                  label:
                    waitingCount > 0
                      ? t('admin.userApps.tabWaiting', { count: waitingCount })
                      : t('admin.userApps.tab')
                }
              ]}
            />
          </div>
        )}

        {!showPersonal && error && (
          <AdminLoadError message={error} framed={false} className="mt-4" action={null} />
        )}

        {/* Apps that users published and no administrator has switched on yet. */}
        {!showPersonal && <WaitingAppsNotice refreshKey={waitingRefresh} />}

        {personalOpened && isFullAdmin && (
          <div
            role="tabpanel"

            id={`tabpanel-${PERSONAL_TAB}`}

            aria-labelledby={`tab-${PERSONAL_TAB}`}

            hidden={!showPersonal}
          >
            <AdminUserAppsTab onWaitingChange={setWaitingCount} refreshKey={waitingRefresh} />
          </div>
        )}

        {showPersonal ? null : (
          <div {...appsPanelProps}>
            {orderDraft ? (
              <div className="mt-6">
                <p className="mb-3 text-sm text-gray-600 dark:text-gray-300">
                  {t(
                    'admin.apps.reorderHelp',
                    'Drag a row or use the arrows to set the order apps appear in for users — in the apps browser, on the start page and in the sidebar. Every app is listed, so search and filters do not apply here. Nothing is saved until you save the new order at the bottom of the page.'
                  )}
                </p>
                <ReorderableList
                  items={orderDraft}
                  onReorder={setOrderDraft}
                  getKey={app => app.id}
                  getLabel={app => getLocalizedContent(app.name, currentLanguage) || app.id}
                  renderItem={(app, index) => (
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="w-8 shrink-0 text-right text-xs font-semibold text-gray-500 dark:text-gray-400">
                        {index + 1}
                      </span>
                      <span
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-bold text-white"
                        style={{ backgroundColor: app.color || '#6B7280' }}
                      >
                        {(getLocalizedContent(app.name, currentLanguage) || app.id)
                          .charAt(0)
                          .toUpperCase()}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-gray-900 dark:text-gray-100">
                          {getLocalizedContent(app.name, currentLanguage) || app.id}
                          {app.enabled === false && (
                            <span className="ml-2 text-xs font-normal text-gray-500 dark:text-gray-400">
                              ({t('admin.apps.status.notPublished')})
                            </span>
                          )}
                        </span>
                        <span className="block truncate text-xs text-gray-500 dark:text-gray-400">
                          {app.id}
                        </span>
                      </span>
                    </div>
                  )}
                />
              </div>
            ) : (
              <>
                <div className="mt-6 flex flex-wrap items-center gap-3">
                  <SearchInput
                    value={searchTerm}
                    onChange={setSearchTerm}
                    placeholder={t('admin.apps.searchPlaceholder', 'Search apps...')}
                  />
                  <FilterSelect
                    label={t('admin.apps.statusLabel', 'Status')}
                    value={filterEnabled}
                    onChange={setFilterEnabled}
                    options={[
                      { value: 'all', label: t('admin.apps.filterAll', 'All Apps') },
                      { value: 'enabled', label: t('admin.apps.filterEnabled') },
                      { value: 'disabled', label: t('admin.apps.filterDisabled') }
                    ]}
                  />
                  {subAgentsOn && (
                    <FilterSelect
                      label={t('admin.apps.delegationLabel', 'Sub-agents')}
                      value={filterDelegation}
                      onChange={setFilterDelegation}
                      options={[
                        { value: 'all', label: t('admin.apps.delegationAll', 'Any level') },
                        ...DELEGATION_LEVELS.map(level => ({
                          value: level,
                          label: t(`admin.apps.delegationLevel.${level}`)
                        }))
                      ]}
                    />
                  )}
                </div>

                {uiConfig?.appsList?.categories?.enabled && (
                  <div className="mt-4 flex flex-wrap gap-2">
                    <button
                      type="button"
                      aria-pressed={selectedCategory === 'all'}
                      onClick={() => setSelectedCategory('all')}
                      className={`px-3 py-1.5 rounded-full text-sm font-medium transition-all ${
                        selectedCategory === 'all'
                          ? 'bg-gray-900 text-white dark:bg-gray-100 dark:text-gray-900'
                          : 'text-gray-600 dark:text-gray-300 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600'
                      }`}
                    >
                      {t('admin.apps.allCategories', 'All Categories')}
                    </button>
                    {categoryChips(uiConfig.appsList.categories.list).map(category => (
                      <button
                        key={category.id}
                        type="button"
                        aria-pressed={selectedCategory === category.id}
                        onClick={() => setSelectedCategory(category.id)}
                        className={`px-3 py-1.5 rounded-full text-sm font-medium transition-all ${
                          selectedCategory === category.id
                            ? 'text-white shadow-sm'
                            : 'text-gray-600 dark:text-gray-300 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600'
                        }`}
                        style={{
                          backgroundColor:
                            selectedCategory === category.id ? category.color : undefined
                        }}
                      >
                        {getLocalizedContent(category.name, currentLanguage)}
                      </button>
                    ))}
                  </div>
                )}

                <div className="mt-6">
                  <DataTable
                    columns={columns}
                    data={filteredApps}
                    getRowId={app => app.id}
                    persistKey="admin.apps"
                    actions={actions}
                    loading={loading}
                    error={loadError}
                    onRetry={loadApps}
                    errorTitle={t('admin.apps.loadError', 'Error loading apps')}
                    onRowClick={app => {
                      setSelectedApp(app);
                      setShowAppDetails(true);
                    }}
                    empty={{
                      icon: 'sparkles',
                      ...emptyText,
                      action: (
                        <button
                          onClick={handleCreateApp}
                          className="inline-flex items-center px-4 py-2 border border-transparent shadow-xs text-sm font-medium rounded-md text-white bg-indigo-600 hover:bg-indigo-700 focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500"
                        >
                          <Icon name="plus" className="h-4 w-4 mr-2" />
                          {t('admin.apps.createApp')}
                        </button>
                      )
                    }}
                  />
                </div>
              </>
            )}
          </div>
        )}

        <AppDetailsPopup
          app={selectedApp}
          isOpen={showAppDetails}
          onClose={() => setShowAppDetails(false)}
        />

        <ConfirmDialog {...confirmDialogProps} />
        <AdminSaveBar
          dirty={orderDirty}
          saving={savingOrder}
          saveLabel={t('admin.apps.saveOrder', 'Save order')}
          message={orderDirty && error ? error : undefined}
          onSave={saveOrder}
          onDiscard={discardOrder}
        />
        <UnsavedChangesDialog blocker={blocker} />
        <SaveSectionsBar leaveGuard />
      </div>
    </SaveSectionsProvider>
  );
}

export default AdminAppsPage;
