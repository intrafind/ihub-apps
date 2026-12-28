// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Drawer from '../../../../shared/components/Drawer';
import StreamingMarkdown from '../../../chat/components/StreamingMarkdown';
import {
  fetchMarketplaceItemDetail,
  fetchMarketplaceItemFile,
  installMarketplaceItem,
  updateMarketplaceItem,
  uninstallMarketplaceItem,
  detachMarketplaceItem
} from '../../../../api/adminApi';
import MarketplaceModelReviewNotice from './MarketplaceModelReviewNotice';
import MarketplaceIntegrationSection from './MarketplaceIntegrationFacts';
import MarketplaceWorkflowUses from './MarketplaceWorkflowUses';
import MarketplaceSkillFiles from './MarketplaceSkillFiles';
import IntegrationReleaseNotes, { releasesBetween } from '../integrations/IntegrationReleaseNotes';
import { IntegrationUpdatePreview, IntegrationUpdateReport } from './IntegrationUpdateMigrations';
import { apiErrorMessage } from '../../../../utils/apiErrorMessage';
import { UPDATE_RETRY_CODES, previewLabels } from './updateMigrationRows';

/**
 * Flatten a potentially nested YAML frontmatter object to dot-path key/value pairs.
 * E.g. { metadata: { author: "foo" } } → [["metadata.author", "foo"]]
 *
 * @param {object} obj - Frontmatter object
 * @param {string} [prefix=''] - Key prefix for nested objects
 * @returns {Array<[string, string]>} Flat [key, value] pairs
 */
function flattenFrontmatter(obj, prefix = '') {
  const result = [];
  for (const [key, val] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
      result.push(...flattenFrontmatter(val, fullKey));
    } else if (Array.isArray(val)) {
      result.push([fullKey, val.join(', ')]);
    } else {
      result.push([fullKey, String(val)]);
    }
  }
  return result;
}

/**
 * Color classes for each item type badge.
 * Matches the type colors used in MarketplaceItemCard for visual consistency.
 */
const TYPE_COLORS = {
  app: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300',
  model: 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300',
  prompt: 'bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-300',
  skill: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
  workflow: 'bg-cyan-100 text-cyan-800 dark:bg-cyan-900/40 dark:text-cyan-300',
  agent: 'bg-info-subtle text-info',
  integration: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300'
};

/**
 * Slide-in detail panel for a single marketplace item.
 *
 * Opens as the shared right-side {@link Drawer} over the browse grid (a modal
 * dialog named by the item's name: focus is trapped inside, Escape and a
 * click on the backdrop close it, and focus returns to the card that opened
 * it). The type, version and installation badges sit in the drawer's
 * subheader, the author is its description. Fetches full item detail
 * from the server on mount. Supports install, update, uninstall, and detach
 * actions. Destructive actions (uninstall, detach) require a confirmation step.
 *
 * Tabs:
 * - Overview: description, tags, and metadata (registry, category, license, install date,
 *   compatibility)
 * - Content: raw JSON preview of the item's content
 * - Files (skills with more than SKILL.md): every file an install would write, readable
 *   one by one, fetched from the registry on demand
 * - Releases (integrations with a release history): the summary per version and the
 *   note files, fetched on demand
 *
 * An item this server version cannot run (`compatible: false`) keeps its
 * detail but Install and Update are disabled with the reason. Updating shows
 * the releases between the installed and the latest version first and, for
 * an integration with installations, what the update's migrations change per
 * installation (`migrationPreview`); after the update it reports each
 * installation's migration (`integrationMigrations`) with a link to its page.
 *
 * @param {Object} props
 * @param {Object} props.item - Initial item data from the browse grid (used as fallback)
 * @param {Function} props.onClose - Called when the panel should be dismissed
 * @param {Function} [props.onAction] - Called after any install/update/uninstall/detach action
 */
function MarketplaceItemDetail({ item: initialItem, onClose, onAction }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [item, setItem] = useState(initialItem);
  const [loading, setLoading] = useState(false);
  const [actionLoading, setActionLoading] = useState(null);
  const [activeTab, setActiveTab] = useState('overview');
  const [confirmAction, setConfirmAction] = useState(null);
  // After an integration update: `{ results, labels }` of `integrationMigrations`.
  const [updateReport, setUpdateReport] = useState(null);
  // Why the update was refused (shown in the update dialog instead of an alert).
  const [updateError, setUpdateError] = useState(null);
  // Failure of install / replace / uninstall / detach, shown in the drawer (not alert()).
  const [actionError, setActionError] = useState(null);

  // Resolve localized text for the current language
  const lang = i18n.language?.split('-')[0] || 'en';
  const displayName = item?.displayName?.[lang] || item?.displayName?.en || item?.name;
  const description = item?.description?.[lang] || item?.description?.en || '';
  // An item with a newer version available is installed too
  const hasUpdate = item?.installationStatus === 'update-available';
  const isInstalled = item?.installationStatus === 'installed' || hasUpdate;
  // Present on this instance, but not installed from the marketplace
  const isLocal = item?.installationStatus === 'local';
  // This server version does not satisfy the item's `compatibility.ihub`
  const incompatible = item?.compatible === false;
  // The version install and update take: the newest the registry offers this
  // server (its channel and the item's pin applied), else the catalog's.
  const targetVersion = item?.offeredVersion || item?.version;
  const hasReleases = item?.type === 'integration' && (item?.releases?.length || 0) > 0;
  // A skill that is more than its SKILL.md: the files can be reviewed one by one
  const skillFiles =
    item?.type === 'skill' && Array.isArray(item.files) && item.files.length > 1
      ? item.files
      : null;
  const tabs = [
    'overview',
    'content',
    ...(skillFiles ? ['files'] : []),
    ...(hasReleases ? ['releases'] : [])
  ];
  const tabLabels = {
    overview: t('admin.marketplace.detail.tabs.overview', 'Overview'),
    content: t('admin.marketplace.detail.tabs.content', 'Content'),
    files: t('admin.marketplace.detail.tabs.files', 'Files ({{count}})', {
      count: skillFiles?.length || 0
    }),
    releases: t('admin.marketplace.detail.tabs.releases', 'Releases')
  };
  const registryId = item?.registryId;
  const itemType = item?.type;
  const itemName = item?.name;
  // Stable between renders: the file viewer fetches when this changes
  const loadItemFile = useCallback(
    path => fetchMarketplaceItemFile(registryId, itemType, itemName, path),
    [registryId, itemType, itemName]
  );

  /**
   * Fetches full item detail from server when the panel opens.
   * Falls back to the initial item data if the request fails.
   * Using the full initialItem object as dependency ensures re-fetch when
   * the parent forces a refresh by creating a new object reference.
   */
  useEffect(() => {
    if (!initialItem) return;
    setLoading(true);
    fetchMarketplaceItemDetail(initialItem.registryId, initialItem.type, initialItem.name)
      .then(data => {
        setItem(data);
      })
      .catch(() => {
        setItem(initialItem);
      })
      .finally(() => setLoading(false));
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [initialItem?.registryId, initialItem?.type, initialItem?.name]);

  /**
   * Executes an item action (install, update, uninstall, or detach),
   * then refreshes the item detail and notifies the parent.
   *
   * @param {string} action - One of: install, replace, update, uninstall, detach
   */
  const handleAction = async action => {
    setActionLoading(action);
    setActionError(null);
    if (action === 'update') setUpdateError(null);
    try {
      if (action === 'install') {
        await installMarketplaceItem(item.registryId, item.type, item.name);
      } else if (action === 'replace') {
        await installMarketplaceItem(item.registryId, item.type, item.name, {
          replaceLocal: true
        });
      } else if (action === 'update') {
        // The update takes exactly the version the dialog showed.
        const updated = await updateMarketplaceItem(item.registryId, item.type, item.name, {
          version: item.offeredVersion || undefined
        });
        // The preview held the installation labels; the results carry ids only.
        setUpdateReport(
          Array.isArray(updated?.integrationMigrations) && updated.integrationMigrations.length > 0
            ? {
                results: updated.integrationMigrations,
                labels: previewLabels(item.migrationPreview, lang)
              }
            : null
        );
      } else if (action === 'uninstall') {
        await uninstallMarketplaceItem(item.registryId, item.type, item.name);
      } else if (action === 'detach') {
        await detachMarketplaceItem(item.registryId, item.type, item.name);
      }

      // Refresh the item to reflect the new installation status
      const updated = await fetchMarketplaceItemDetail(item.registryId, item.type, item.name);
      setItem(updated);
      onAction?.();
      setConfirmAction(null);
    } catch (err) {
      if (action === 'update') {
        const data = err?.response?.data;
        setUpdateError({
          retry: UPDATE_RETRY_CODES.includes(data?.code),
          message: data?.detail || err?.message || ''
        });
      } else {
        setActionError(apiErrorMessage(err, t, `${action} failed`));
      }
    } finally {
      setActionLoading(null);
    }
  };

  // Type, version and installation state, under the drawer's title
  const headerBadges = (
    <div
      className="flex flex-wrap items-center gap-2 px-5 py-2 border-b border-gray-200 dark:border-gray-700"
      data-testid="marketplace-detail-badges"
    >
      <span
        className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${
          TYPE_COLORS[item?.type] || 'bg-gray-100 dark:bg-gray-700 text-gray-800 dark:text-gray-200'
        }`}
      >
        {t(`admin.marketplace.types.${item?.type}`, item?.type)}
      </span>
      {item?.version && (
        <span className="text-xs text-gray-500 dark:text-gray-400">v{item.version}</span>
      )}
      {item?.pin && (
        <span
          className="inline-flex items-center px-2 py-0.5 rounded-sm text-xs font-medium bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200"
          data-testid="version-pin"
        >
          {t('admin.marketplace.versionPolicy.pinned', 'Pinned to {{pin}}', {
            pin: item.pin
          })}
        </span>
      )}
      {item?.offeredVersion && item.offeredVersion !== item.version && (
        <span className="text-xs text-gray-500 dark:text-gray-400" data-testid="offered-version">
          {t('admin.marketplace.versionPolicy.offered', 'offered here: v{{version}}', {
            version: item.offeredVersion
          })}
        </span>
      )}
      {isInstalled && (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-sm text-xs font-medium bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300">
          <span aria-hidden="true">&#x2713;</span> {t('admin.marketplace.installed', 'Installed')}
        </span>
      )}
      {isLocal && (
        <span className="inline-flex items-center px-2 py-0.5 rounded-sm text-xs font-medium bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
          {t('admin.marketplace.localCopy', 'Local copy')}
        </span>
      )}
    </div>
  );

  return (
    <Drawer
      isOpen
      onClose={onClose}
      size="lg"
      title={displayName}
      description={
        item?.author
          ? t('admin.marketplace.byAuthor', 'by {{author}}', { author: item.author })
          : undefined
      }
      subheader={headerBadges}
      bodyClassName="flex flex-col"
      data-testid="marketplace-item-detail"
    >
      {/* Fills the drawer body: the bars above the tabs stay, the tab content scrolls */}
      <div className="flex min-h-0 flex-1 flex-col">
        {/* Action buttons bar */}
        <div className="flex gap-2 px-6 py-3 bg-gray-50 dark:bg-gray-900 border-b border-gray-200 dark:border-gray-700">
          {isLocal && (
            <>
              {item?.type === 'skill' && (
                <button
                  onClick={() => {
                    onClose();
                    navigate(`/admin/skills/${item.name}`);
                  }}
                  className="px-4 py-2 bg-action text-white rounded-lg hover:bg-action-hover text-sm font-medium"
                >
                  {t('admin.marketplace.viewSkill', 'View Skill')}
                </button>
              )}
              {item?.type === 'integration' && (
                <button
                  onClick={() => {
                    onClose();
                    navigate(`/admin/integrations?install=${encodeURIComponent(item.name)}`);
                  }}
                  className="px-4 py-2 bg-action text-white rounded-lg hover:bg-action-hover text-sm font-medium"
                >
                  {t('admin.marketplace.viewIntegration', 'Set up integration')}
                </button>
              )}
              <button
                onClick={() => setConfirmAction('replace')}
                disabled={!!actionLoading}
                className="px-4 py-2 border border-amber-300 text-amber-700 dark:border-amber-700 dark:text-amber-300 rounded-lg hover:bg-amber-50 dark:hover:bg-amber-900/20 disabled:opacity-50 text-sm font-medium"
              >
                {t('admin.marketplace.replaceLocal', 'Replace local copy')}
              </button>
            </>
          )}
          {!isInstalled && !isLocal && (
            <button
              onClick={() => handleAction('install')}
              disabled={actionLoading === 'install' || incompatible}
              title={
                incompatible
                  ? t(
                      'admin.marketplace.incompatibleShort',
                      'Not compatible with this $t(product.nameShort) version'
                    )
                  : undefined
              }
              className="px-4 py-2 bg-action text-white rounded-lg hover:bg-action-hover disabled:opacity-50 text-sm font-medium"
            >
              {actionLoading === 'install' ? '...' : t('admin.marketplace.install', 'Install')}
            </button>
          )}
          {hasUpdate && (
            <button
              onClick={() => setConfirmAction('update')}
              disabled={!!actionLoading || incompatible}
              title={
                incompatible
                  ? t(
                      'admin.marketplace.incompatibleShort',
                      'Not compatible with this $t(product.nameShort) version'
                    )
                  : undefined
              }
              className="px-4 py-2 bg-orange-700 text-white rounded-lg hover:bg-orange-800 disabled:opacity-50 text-sm font-medium"
            >
              {actionLoading === 'update'
                ? '...'
                : item?.installation?.version
                  ? t('admin.marketplace.updateTo', 'Update {{from}} → {{to}}', {
                      from: item.installation.version,
                      to: targetVersion
                    })
                  : t('admin.marketplace.update', 'Update')}
            </button>
          )}
          {isInstalled && (
            <>
              {item?.type === 'skill' && (
                <button
                  onClick={() => {
                    onClose();
                    navigate(`/admin/skills/${item.name}`);
                  }}
                  className="px-4 py-2 bg-action text-white rounded-lg hover:bg-action-hover text-sm font-medium"
                >
                  {t('admin.marketplace.viewSkill', 'View Skill')}
                </button>
              )}
              {item?.type === 'integration' && (
                <button
                  onClick={() => {
                    onClose();
                    navigate(`/admin/integrations?install=${encodeURIComponent(item.name)}`);
                  }}
                  className="px-4 py-2 bg-action text-white rounded-lg hover:bg-action-hover text-sm font-medium"
                >
                  {t('admin.marketplace.viewIntegration', 'Set up integration')}
                </button>
              )}
              <button
                onClick={() => setConfirmAction('uninstall')}
                disabled={!!actionLoading}
                className="px-4 py-2 border border-red-300 text-red-600 rounded-lg hover:bg-red-50 dark:hover:bg-red-900/20 disabled:opacity-50 text-sm font-medium"
              >
                {t('admin.marketplace.uninstall', 'Uninstall')}
              </button>
              <button
                onClick={() => setConfirmAction('detach')}
                disabled={!!actionLoading}
                className="px-4 py-2 border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50 text-sm font-medium"
              >
                {t('admin.marketplace.detach', 'Detach')}
              </button>
            </>
          )}
        </div>

        {item?.type === 'model' && <MarketplaceModelReviewNotice className="mx-6 mt-3" />}

        {/* Why Install and Update are disabled */}
        {incompatible && (
          <p
            className="mx-6 my-3 text-sm text-amber-700 dark:text-amber-400"
            data-testid="incompatible-reason"
          >
            {t(
              'admin.marketplace.incompatible',
              'Needs $t(product.nameShort) {{requires}}; this server runs {{version}}.',
              { requires: item.requires, version: item.serverVersion || '?' }
            )}
          </p>
        )}

        {/* Why a local item cannot simply be installed */}
        {isLocal && !confirmAction && (
          <p className="mx-6 my-3 text-sm text-gray-600 dark:text-gray-300">
            {t(
              'admin.marketplace.localCopyHint',
              'This instance already has an item with this ID that was not installed from the marketplace. Installing replaces it.'
            )}
          </p>
        )}

        {/* Update dialog: what changes between the installed and the latest version */}
        {confirmAction === 'update' && (
          <div
            className="mx-6 my-3 p-4 bg-orange-50 dark:bg-orange-900/20 border border-orange-200 dark:border-orange-700 rounded-lg"
            data-testid="update-dialog"
          >
            <p className="text-sm font-medium text-orange-900 dark:text-orange-100 mb-1">
              {t('admin.marketplace.updateTo', 'Update {{from}} → {{to}}', {
                from: item?.installation?.version || '?',
                to: targetVersion
              })}
            </p>
            {item?.requires && (
              <p className="text-xs text-orange-800 dark:text-orange-200 mb-2">
                {t(
                  'admin.marketplace.compatibilityLine',
                  'Compatibility: $t(product.nameShort) {{requires}}',
                  {
                    requires: item.requires
                  }
                )}
              </p>
            )}
            <p className="text-sm text-orange-800 dark:text-orange-200 mb-3">
              {t(
                'admin.marketplace.confirmUpdate',
                'The installed files are replaced with the catalog version; local edits are lost.'
              )}
            </p>
            {item?.type === 'integration' && (
              <IntegrationUpdatePreview preview={item.migrationPreview || null} />
            )}
            {hasReleases && (
              <div className="mb-3 p-3 bg-white dark:bg-gray-800 rounded-md">
                <IntegrationReleaseNotes
                  releases={releasesBetween(
                    item.releases,
                    item.installation?.version,
                    targetVersion
                  )}
                  loadFile={loadItemFile}
                  emptyText={t(
                    'admin.marketplace.noReleasesBetween',
                    'The catalog lists no release notes between these versions.'
                  )}
                />
              </div>
            )}
            {updateError && (
              <div
                role="alert"
                className="mb-3 p-3 rounded-md border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/30 text-sm text-red-800 dark:text-red-200"
                data-testid="update-error"
              >
                {updateError.retry && (
                  <p className="font-medium">
                    {t(
                      'admin.marketplace.migration.locked',
                      'A migration of an installation of this integration is running. Nothing was changed; try again in a moment.'
                    )}
                  </p>
                )}
                <p className="break-words">{updateError.message}</p>
              </div>
            )}
            <div className="flex gap-2">
              <button
                onClick={() => handleAction('update')}
                disabled={!!actionLoading}
                className="px-3 py-1.5 bg-orange-700 text-white rounded-sm text-sm disabled:opacity-50"
              >
                {actionLoading === 'update' ? '...' : t('admin.marketplace.update', 'Update')}
              </button>
              <button
                onClick={() => {
                  setConfirmAction(null);
                  setUpdateError(null);
                }}
                className="px-3 py-1.5 border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 rounded-sm text-sm"
              >
                {t('common.cancel', 'Cancel')}
              </button>
            </div>
          </div>
        )}

        {/* After an integration update: what happened to each installation */}
        {updateReport && (
          <IntegrationUpdateReport
            results={updateReport.results}
            labels={updateReport.labels}
            onDismiss={() => setUpdateReport(null)}
          />
        )}

        {/* Destructive action confirmation inline panel */}
        {confirmAction && confirmAction !== 'update' && (
          <div className="mx-6 my-3 p-4 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-700 rounded-lg">
            <p className="text-sm text-yellow-800 dark:text-yellow-200 mb-3">
              {confirmAction === 'replace'
                ? t(
                    'admin.marketplace.confirmReplaceLocal',
                    'Replace the local copy with the marketplace version? Changes made to the local copy are lost. A model keeps its API key and default setting.'
                  )
                : confirmAction === 'uninstall'
                  ? t(
                      'admin.marketplace.confirmUninstall',
                      `Are you sure you want to uninstall "${displayName}"? This will delete the files.`
                    )
                  : t(
                      'admin.marketplace.confirmDetach',
                      `Detach "${displayName}" from marketplace tracking? Files will be kept.`
                    )}
            </p>
            <div className="flex gap-2">
              <button
                onClick={() => handleAction(confirmAction)}
                disabled={!!actionLoading}
                className="px-3 py-1.5 bg-red-600 text-white rounded-sm text-sm disabled:opacity-50"
              >
                {actionLoading === confirmAction
                  ? '...'
                  : confirmAction === 'replace'
                    ? t('admin.marketplace.replaceLocal', 'Replace local copy')
                    : confirmAction === 'uninstall'
                      ? t('admin.marketplace.uninstall', 'Uninstall')
                      : t('admin.marketplace.detach', 'Detach')}
              </button>
              <button
                onClick={() => setConfirmAction(null)}
                className="px-3 py-1.5 border border-gray-300 dark:border-gray-600 text-gray-600 dark:text-gray-300 rounded-sm text-sm"
              >
                {t('common.cancel', 'Cancel')}
              </button>
            </div>
          </div>
        )}

        {actionError && (
          <div
            role="alert"
            className="mx-6 my-3 p-3 rounded-md border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/30 text-sm text-red-800 dark:text-red-200 break-words"
            data-testid="action-error"
          >
            {actionError}
          </div>
        )}

        {/* Tab navigation */}
        <div className="flex border-b border-gray-200 dark:border-gray-700 px-6">
          {tabs.map(tab => (
            <button
              key={tab}
              onClick={() => setActiveTab(tab)}
              className={`py-3 px-4 text-sm font-medium border-b-2 transition-colors ${
                activeTab === tab
                  ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                  : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
              }`}
              aria-current={activeTab === tab ? 'page' : undefined}
            >
              {tabLabels[tab]}
            </button>
          ))}
        </div>

        {/* Tab content area */}
        <div className="flex-1 overflow-y-auto">
          {loading && (
            <div className="flex items-center justify-center py-12">
              <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-blue-600" />
            </div>
          )}

          {/* Overview tab */}
          {!loading && activeTab === 'overview' && (
            <div className="p-6 space-y-6">
              {description && (
                <div>
                  <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2">
                    {t('admin.marketplace.detail.description', 'Description')}
                  </h3>
                  <p className="text-gray-600 dark:text-gray-400 text-sm leading-relaxed">
                    {description}
                  </p>
                </div>
              )}

              {item?.tags && item.tags.length > 0 && (
                <div>
                  <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2">
                    {t('admin.marketplace.detail.tags', 'Tags')}
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    {item.tags.map(tag => (
                      <span
                        key={tag}
                        className="px-2.5 py-1 bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 rounded-full text-sm"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Integrations: the four fixed facts and the declared actions */}
              {item?.type === 'integration' && <MarketplaceIntegrationSection facts={item.facts} />}

              {/* Workflows: what the workflow reaches, before it is installed */}
              {item?.type === 'workflow' && <MarketplaceWorkflowUses uses={item.workflowUses} />}

              {/* Metadata table */}
              <div className="border border-gray-200 dark:border-gray-700 rounded-lg p-4 space-y-3">
                {item?.source?.url && (
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-500 dark:text-gray-400">
                      {t('admin.marketplace.detail.source', 'Source')}
                    </span>
                    <a
                      href={item.source.url
                        .replace(
                          /^https?:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/,
                          'https://github.com/$1/$2/blob/$3/$4'
                        )
                        .replace(/\/refs\/heads\/([^/]+)\//, '/$1/')}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-blue-600 dark:text-blue-400 hover:underline truncate max-w-xs"
                    >
                      GitHub
                    </a>
                  </div>
                )}
                {item?.registryName && (
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-500 dark:text-gray-400">
                      {t('admin.marketplace.detail.registry', 'Registry')}
                    </span>
                    <span className="text-gray-900 dark:text-white">{item.registryName}</span>
                  </div>
                )}
                {item?.category && (
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-500 dark:text-gray-400">
                      {t('admin.marketplace.detail.category', 'Category')}
                    </span>
                    <span className="text-gray-900 dark:text-white">{item.category}</span>
                  </div>
                )}
                {item?.license && (
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-500 dark:text-gray-400">
                      {t('admin.marketplace.detail.license', 'License')}
                    </span>
                    {/^https?:\/\//i.test(item.licenseUrl || '') ? (
                      <a
                        href={item.licenseUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-blue-600 dark:text-blue-400 hover:underline text-right"
                      >
                        {item.license}
                      </a>
                    ) : (
                      <span className="text-gray-900 dark:text-white">{item.license}</span>
                    )}
                  </div>
                )}
                {item?.installation && (
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-500 dark:text-gray-400">
                      {t('admin.marketplace.detail.installedAt', 'Installed')}
                    </span>
                    <span className="text-gray-900 dark:text-white">
                      {new Date(item.installation.installedAt).toLocaleDateString()}
                      {item.installation.version ? ` · v${item.installation.version}` : ''}
                    </span>
                  </div>
                )}
                {item?.requires && (
                  <div className="flex justify-between text-sm">
                    <span className="text-gray-500 dark:text-gray-400">
                      {t('admin.marketplace.detail.compatibility', 'Compatibility')}
                    </span>
                    <span
                      className={
                        incompatible
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-gray-900 dark:text-white'
                      }
                    >
                      {t(
                        'admin.marketplace.detail.compatibilityValue',
                        '$t(product.nameShort) {{requires}}',
                        {
                          requires: item.requires
                        }
                      )}
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Releases tab - the definition's release history with notes on demand */}
          {!loading && activeTab === 'releases' && (
            <div className="p-6">
              <IntegrationReleaseNotes
                releases={item.releases}
                loadFile={loadItemFile}
                installedVersion={item?.installation?.version}
              />
            </div>
          )}

          {/* Files tab - every file of a skill, read from the registry on demand */}
          {!loading && activeTab === 'files' && skillFiles && (
            <div className="p-6">
              <MarketplaceSkillFiles
                key={`${registryId}:${itemName}`}
                files={skillFiles}
                loadFile={loadItemFile}
              />
            </div>
          )}

          {/* Content tab - markdown or JSON preview of item content */}
          {!loading && activeTab === 'content' && (
            <div className="p-6">
              {item?.contentPreview ? (
                item.contentPreview.body !== undefined ? (
                  // Structured skill preview: frontmatter metadata table + markdown body
                  <div className="space-y-4">
                    {item.contentPreview.frontmatter &&
                      Object.keys(item.contentPreview.frontmatter).length > 0 && (
                        <div className="border border-gray-200 dark:border-gray-700 rounded-lg p-4 space-y-2">
                          {flattenFrontmatter(item.contentPreview.frontmatter).map(([key, val]) => (
                            <div key={key} className="flex justify-between text-sm gap-4">
                              <span className="text-gray-500 dark:text-gray-400 shrink-0">
                                {key}
                              </span>
                              <span className="text-gray-900 dark:text-white text-right">
                                {val}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    <div className="prose dark:prose-invert max-w-none text-sm">
                      <StreamingMarkdown content={item.contentPreview.body} />
                    </div>
                  </div>
                ) : typeof item.contentPreview === 'string' ? (
                  <div className="prose dark:prose-invert max-w-none text-sm">
                    <StreamingMarkdown content={item.contentPreview} />
                  </div>
                ) : (
                  <pre className="text-xs bg-gray-50 dark:bg-gray-900 p-4 rounded-lg overflow-x-auto text-gray-700 dark:text-gray-300 border border-gray-200 dark:border-gray-700 whitespace-pre-wrap">
                    {JSON.stringify(item.contentPreview, null, 2)}
                  </pre>
                )
              ) : (
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  {t('admin.marketplace.detail.noPreview', 'No content preview available.')}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </Drawer>
  );
}

export default MarketplaceItemDetail;
