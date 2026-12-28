// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useEffect, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  fetchMarketplaceRegistries,
  deleteMarketplaceRegistry,
  refreshMarketplaceRegistry,
  updateMarketplaceRegistry
} from '../../../api/adminApi';
import RegistryFormDialog from '../components/marketplace/RegistryFormDialog';
import AdminLoadError from '../components/AdminLoadError';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import { useConfirmAction } from '../hooks/useConfirmAction';
import { deleteConfirmText } from '../utils/confirmText';
import { isShippedRegistry } from '../utils/shippedRegistries';

/**
 * Admin page for managing marketplace registries.
 *
 * Allows administrators to view, create, edit, delete, and refresh
 * marketplace registries. Each registry provides a catalog of installable
 * content (apps, models, prompts, skills, workflows).
 *
 * Follows the same layout and UX patterns as AdminProvidersPage.
 */
function AdminMarketplaceRegistriesPage() {
  const { t } = useTranslation();
  const [registries, setRegistries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [editingRegistry, setEditingRegistry] = useState(null);
  const [refreshingId, setRefreshingId] = useState(null);
  // A failed row action (refresh, enable/disable), shown inline above the list.
  const [actionError, setActionError] = useState(null);
  const { requestConfirm, dialogProps: confirmDialogProps } = useConfirmAction();
  // Focus target after a delete: the registry's row (and its button) is gone.
  const headingRef = useRef(null);

  /**
   * Loads all registries from the server and updates local state.
   * Wrapped in useCallback to be a stable dependency for useEffect.
   */
  const loadRegistries = useCallback(async () => {
    try {
      setLoading(true);
      const data = await fetchMarketplaceRegistries();
      setRegistries(Array.isArray(data) ? data : []);
      setError(null);
    } catch (err) {
      setError(err.message || 'Failed to load registries');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRegistries();
  }, [loadRegistries]);

  /**
   * Triggers a manual sync/refresh of the registry's remote catalog.
   *
   * @param {string} id - The registry ID to refresh
   */
  const handleRefresh = async id => {
    setRefreshingId(id);
    setActionError(null);
    try {
      await refreshMarketplaceRegistry(id);
      await loadRegistries();
    } catch (err) {
      setActionError(
        err.message || t('admin.marketplace.registries.refreshFailed', 'Refresh failed')
      );
    } finally {
      setRefreshingId(null);
    }
  };

  /**
   * Deletes a registry after a named confirmation (AX-B14). A registry iHub
   * ships has no restore path in the UI, so its dialog also asks for the
   * registry id to be typed.
   *
   * @param {Object} registry - The registry object to delete
   */
  const handleDelete = registry => {
    const shipped = isShippedRegistry(registry);
    requestConfirm({
      ...deleteConfirmText({
        typeKey: 'registry',
        typeFallback: 'registry',
        name: registry.name || registry.id,
        t,
        message: t(
          'admin.marketplace.registries.deleteConsequence',
          'Its catalog disappears from the marketplace and the cached catalog data is removed. Items already installed from it stay installed.'
        )
      }),
      consequences: shipped
        ? [
            t(
              'admin.marketplace.registries.deleteShipped',
              'This registry ships with $t(product.nameShort). There is no "restore default": to get it back, you have to add it again by hand.'
            )
          ]
        : undefined,
      typedConfirmation: shipped ? { token: registry.id } : undefined,
      action: async () => {
        await deleteMarketplaceRegistry(registry.id);
        await loadRegistries();
      },
      focusAfterSuccess: headingRef
    });
  };

  /**
   * Toggles the enabled/disabled state of a registry.
   *
   * @param {Object} registry - The registry object to toggle
   */
  const handleToggleEnabled = async registry => {
    setActionError(null);
    try {
      await updateMarketplaceRegistry(registry.id, { ...registry, enabled: !registry.enabled });
      await loadRegistries();
    } catch (err) {
      setActionError(
        err.message || t('admin.marketplace.registries.updateFailed', 'Update failed')
      );
    }
  };

  /**
   * Called after a successful save in the form dialog.
   * Closes the dialog and reloads the registry list.
   */
  const handleSaved = () => {
    setShowForm(false);
    setEditingRegistry(null);
    loadRegistries();
  };

  return (
    <>
      <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          {/* Page header with breadcrumb and add button */}
          <div className="flex items-center justify-between mb-6">
            <div>
              <div className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400 mb-1">
                <Link to="/admin/marketplace" className="hover:text-blue-600">
                  {t('admin.nav.marketplace', 'Marketplace')}
                </Link>
                <span>/</span>
                <span>{t('admin.marketplace.registries.title', 'Registries')}</span>
              </div>
              <h1
                ref={headingRef}
                tabIndex={-1}
                className="text-2xl font-bold text-gray-900 dark:text-white focus:outline-hidden focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2 rounded-sm"
              >
                {t('admin.marketplace.registries.title', 'Marketplace Registries')}
              </h1>
              <p className="text-gray-500 dark:text-gray-400 mt-1">
                {t(
                  'admin.marketplace.registries.subtitle',
                  'Manage content registries to discover and install apps, models, prompts, skills, workflows, and agents.'
                )}
              </p>
            </div>
            <button
              onClick={() => {
                setEditingRegistry(null);
                setShowForm(true);
              }}
              className="inline-flex items-center px-4 py-2 bg-action text-white rounded-lg hover:bg-action-hover font-medium text-sm"
            >
              + {t('admin.marketplace.registries.addRegistry', 'Add Registry')}
            </button>
          </div>

          {/* Loading spinner */}
          {loading && (
            <div className="flex items-center justify-center py-12">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
            </div>
          )}

          {/* Error message */}
          {error && <AdminLoadError message={error} framed={false} action={null} />}
          {actionError && (
            <AdminLoadError
              message={actionError}
              framed={false}
              className="mb-4"
              action={{
                label: t('common.dismiss', 'Dismiss'),
                onClick: () => setActionError(null)
              }}
            />
          )}

          {/* Empty state */}
          {!loading && !error && registries.length === 0 && (
            <div className="text-center py-12 bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700">
              <p className="text-gray-500 dark:text-gray-400 mb-4">
                {t('admin.marketplace.registries.empty', 'No registries configured yet.')}
              </p>
              <button
                onClick={() => setShowForm(true)}
                className="px-4 py-2 bg-action text-white rounded-lg hover:bg-action-hover text-sm font-medium"
              >
                {t('admin.marketplace.registries.addFirst', 'Add your first registry')}
              </button>
            </div>
          )}

          {/* Registries table */}
          {!loading && registries.length > 0 && (
            <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 overflow-hidden">
              <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
                <thead className="bg-gray-50 dark:bg-gray-900">
                  <tr>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                      {t('admin.marketplace.registries.columns.name', 'Name')}
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                      {t('admin.marketplace.registries.columns.source', 'Source')}
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                      {t('admin.marketplace.registries.columns.items', 'Items')}
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                      {t('admin.marketplace.registries.columns.lastSynced', 'Last Synced')}
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                      {t('common.enabled', 'Enabled')}
                    </th>
                    <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                      {t('common.actions', 'Actions')}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
                  {registries.map(registry => (
                    <tr key={registry.id} className="hover:bg-gray-50 dark:hover:bg-gray-700/50">
                      <td className="px-6 py-4">
                        <div className="font-medium text-gray-900 dark:text-white">
                          {registry.name}
                        </div>
                        {registry.description && (
                          <div className="text-sm text-gray-500 dark:text-gray-400">
                            {registry.description}
                          </div>
                        )}
                      </td>
                      <td className="px-6 py-4">
                        <div
                          className="text-sm text-gray-600 dark:text-gray-300 font-mono truncate max-w-xs"
                          title={registry.source}
                        >
                          {registry.source}
                        </div>
                      </td>
                      <td className="px-6 py-4 text-sm text-gray-600 dark:text-gray-300">
                        {registry.itemCount ?? '–'}
                      </td>
                      <td className="px-6 py-4 text-sm text-gray-500 dark:text-gray-400">
                        {registry.lastSynced
                          ? new Date(registry.lastSynced).toLocaleString()
                          : t('admin.marketplace.registries.neverSynced', 'Never')}
                      </td>
                      <td className="px-6 py-4">
                        {/* Toggle switch for enabled state */}
                        <button
                          onClick={() => handleToggleEnabled(registry)}
                          className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                            registry.enabled ? 'bg-blue-600' : 'bg-gray-300 dark:bg-gray-600'
                          }`}
                          aria-label={
                            registry.enabled
                              ? t('common.disable', 'Disable')
                              : t('common.enable', 'Enable')
                          }
                        >
                          <span
                            className={`inline-block h-3 w-3 transform rounded-full bg-white transition-transform ${
                              registry.enabled ? 'translate-x-5' : 'translate-x-1'
                            }`}
                          />
                        </button>
                      </td>
                      <td className="px-6 py-4 text-right">
                        <div className="flex items-center justify-end gap-2">
                          <button
                            onClick={() => handleRefresh(registry.id)}
                            disabled={refreshingId === registry.id}
                            className="text-sm text-blue-600 hover:text-blue-700 disabled:opacity-50"
                          >
                            {refreshingId === registry.id ? '...' : t('common.refresh', 'Refresh')}
                          </button>
                          <button
                            onClick={() => {
                              setEditingRegistry(registry);
                              setShowForm(true);
                            }}
                            className="text-sm text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-200"
                          >
                            {t('common.edit', 'Edit')}
                          </button>
                          <button
                            onClick={() => handleDelete(registry)}
                            className="text-sm text-red-600 hover:text-red-700"
                          >
                            {t('common.delete', 'Delete')}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Registry create/edit dialog */}
      {showForm && (
        <RegistryFormDialog
          registry={editingRegistry}
          onSave={handleSaved}
          onCancel={() => {
            setShowForm(false);
            setEditingRegistry(null);
          }}
        />
      )}
      <ConfirmDialog {...confirmDialogProps} />
    </>
  );
}

export default AdminMarketplaceRegistriesPage;
