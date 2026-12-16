// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { useFilterState } from '../hooks/useFilterState';
import { useTranslation } from 'react-i18next';
import { useCursorPager } from '../../../shared/hooks/useCursorPager';
import { browseMarketplace, fetchMarketplaceRegistries } from '../../../api/adminApi';
import MarketplaceItemCard from '../components/marketplace/MarketplaceItemCard';
import MarketplaceTypeTabs, {
  CONTENT_ADMIN_MARKETPLACE_TYPES,
  MARKETPLACE_TYPES
} from '../components/marketplace/MarketplaceTypeTabs';
import { useAuth } from '../../../shared/contexts/AuthContext';
import MarketplaceItemDetail from '../components/marketplace/MarketplaceItemDetail';

/**
 * Main marketplace browse page for the admin panel.
 *
 * Fetches and displays items from all configured registries with filtering
 * by type (tabs), search text, registry, and installation status.
 * Clicking an item card opens a detail slide-in panel.
 *
 * When no registries are configured, shows an empty state with a call-to-action
 * to navigate to the registries management page.
 *
 * Architecture note: all API calls are isolated in named callbacks wrapped
 * in useCallback to allow stable dependency arrays and prevent infinite
 * render loops.
 */
function AdminMarketplacePage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  // Content admins install apps, prompts, skills and workflows; the registries,
  // models and integrations stay with full admins (the server enforces it).
  const isContentAdminOnly = Boolean(
    user?.permissions?.contentAdmin && !user?.permissions?.adminAccess && !user?.isAdmin
  );
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState(null);
  const [loading, setLoading] = useState(true);
  const [registries, setRegistries] = useState([]);
  const [selectedItem, setSelectedItem] = useState(null);

  // Filter state (URL-persisted)
  const [activeType, setActiveType] = useFilterState('type', 'all');
  const [search, setSearch] = useFilterState('q', '');
  const [selectedRegistry, setSelectedRegistry] = useFilterState('registry', '');
  const [statusFilter, setStatusFilter] = useFilterState('status', 'all');
  const { cursor, page, hasPrevious, goNext, goPrevious, reset: resetPaging } = useCursorPager();

  // Type badge counts derived from a full unfiltered fetch
  const [typeCounts, setTypeCounts] = useState({});

  /**
   * Loads the filtered item list for the current page.
   * Re-runs whenever any filter or pagination state changes.
   */
  const loadItems = useCallback(async () => {
    setLoading(true);
    try {
      const result = await browseMarketplace({
        type: activeType !== 'all' ? activeType : undefined,
        search: search || undefined,
        registry: selectedRegistry || undefined,
        status: statusFilter !== 'all' ? statusFilter : undefined,
        cursor: cursor || undefined,
        limit: 24
      });
      setItems(result?.items || []);
      setTotal(result?.total || 0);
      setNextCursor(result?.nextCursor || null);
    } catch (err) {
      console.error('Error loading marketplace items:', err);
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [activeType, search, selectedRegistry, statusFilter, cursor]);

  /**
   * Loads all items without type filter to compute per-type counts for tabs.
   * Runs once on mount and after any item action (install/uninstall).
   */
  const loadTypeCounts = useCallback(async () => {
    try {
      const result = await browseMarketplace({ limit: 1000 });
      const counts = { all: result?.total || 0 };
      (result?.items || []).forEach(item => {
        counts[item.type] = (counts[item.type] || 0) + 1;
      });
      setTypeCounts(counts);
    } catch {
      // Counts are non-critical; silently ignore errors
    }
  }, []);

  /** Loads the list of registries for the filter dropdown */
  const loadRegistries = useCallback(async () => {
    try {
      const data = await fetchMarketplaceRegistries();
      setRegistries(Array.isArray(data) ? data : []);
    } catch {
      // Registry list is non-critical for browsing; silently ignore
    }
  }, []);

  useEffect(() => {
    loadItems();
  }, [loadItems]);

  useEffect(() => {
    loadRegistries();
    loadTypeCounts();
  }, [loadRegistries, loadTypeCounts]);

  /**
   * Switches the active type filter and resets pagination to page 1.
   *
   * @param {string} type - The new type key to filter by
   */
  const handleTypeChange = type => {
    setActiveType(type);
    resetPaging();
  };

  /**
   * Updates the search query and resets pagination to page 1.
   *
   * @param {React.ChangeEvent<HTMLInputElement>} e - Input change event
   */
  const handleSearch = e => {
    setSearch(e.target.value);
    resetPaging();
  };

  /**
   * Refreshes item list and type counts after an install/uninstall/detach action.
   * Also invalidates the selected item so the detail panel re-fetches its data.
   */
  const handleItemAction = () => {
    loadItems();
    loadTypeCounts();
    if (selectedItem) {
      // Force the detail panel to re-fetch by setting a new object reference
      setSelectedItem(prev => ({ ...prev }));
    }
  };

  const noRegistries = !loading && registries.length === 0;

  return (
    <>
      <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          {/* Page header */}
          <div className="flex items-center justify-between mb-6">
            <div>
              <h1 className="text-2xl font-bold text-gray-900 dark:text-white">
                {t('admin.nav.marketplace', 'Marketplace')}
              </h1>
              <p className="text-gray-500 dark:text-gray-400 mt-1">
                {t('admin.marketplace.subtitle', 'Discover and install content from registries')}
              </p>
            </div>
            {!isContentAdminOnly && (
              <Link
                to="/admin/marketplace/registries"
                className="inline-flex items-center px-4 py-2 border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700 text-sm font-medium"
              >
                {t('admin.marketplace.manageRegistries', 'Manage Registries')}
              </Link>
            )}
          </div>

          {/* Empty state: no registries configured */}
          {noRegistries && (
            <div className="text-center py-16 bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700">
              <div className="text-4xl mb-4" aria-hidden="true">
                &#x1F3EA;
              </div>
              <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-2">
                {t('admin.marketplace.noRegistries.title', 'No registries configured')}
              </h3>
              <p className="text-gray-500 dark:text-gray-400 mb-6 max-w-md mx-auto">
                {t(
                  'admin.marketplace.noRegistries.description',
                  'Add a marketplace registry to discover and install apps, models, prompts, skills, and workflows.'
                )}
              </p>
              {isContentAdminOnly ? (
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  {t(
                    'admin.marketplace.noRegistries.askAdmin',
                    'Ask an administrator to add a registry.'
                  )}
                </p>
              ) : (
                <Link
                  to="/admin/marketplace/registries"
                  className="inline-flex items-center px-4 py-2 bg-action text-white rounded-lg hover:bg-action-hover text-sm font-medium"
                >
                  {t('admin.marketplace.noRegistries.cta', 'Add Registry')}
                </Link>
              )}
            </div>
          )}

          {/* Main browse interface */}
          {!noRegistries && (
            <>
              {/* Type filter tabs */}
              <MarketplaceTypeTabs
                activeType={activeType}
                onChange={handleTypeChange}
                counts={typeCounts}
                types={isContentAdminOnly ? CONTENT_ADMIN_MARKETPLACE_TYPES : MARKETPLACE_TYPES}
              />

              {/* Filter bar: search, registry selector, status selector */}
              <div className="flex flex-wrap gap-3 mb-6 mt-4">
                <input
                  type="text"
                  value={search}
                  onChange={handleSearch}
                  placeholder={t('admin.marketplace.searchPlaceholder', 'Search items...')}
                  className="flex-1 min-w-48 px-3 py-2 border border-admin-control-border dark:border-admin-control-border-dark rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white text-sm"
                />
                <select
                  aria-label={t('admin.marketplace.filterRegistry', 'Filter by registry')}
                  value={selectedRegistry}
                  onChange={e => {
                    setSelectedRegistry(e.target.value);
                    resetPaging();
                  }}
                  className="px-3 py-2 border border-admin-control-border dark:border-admin-control-border-dark rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white text-sm"
                >
                  <option value="">{t('admin.marketplace.allRegistries', 'All Registries')}</option>
                  {registries.map(r => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
                <select
                  aria-label={t('admin.marketplace.filterStatus', 'Filter by status')}
                  value={statusFilter}
                  onChange={e => {
                    setStatusFilter(e.target.value);
                    resetPaging();
                  }}
                  className="px-3 py-2 border border-admin-control-border dark:border-admin-control-border-dark rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white text-sm"
                >
                  <option value="all">{t('admin.marketplace.statusAll', 'All Status')}</option>
                  <option value="available">
                    {t('admin.marketplace.statusAvailable', 'Available')}
                  </option>
                  <option value="installed">
                    {t('admin.marketplace.statusInstalled', 'Installed')}
                  </option>
                  <option value="local">{t('admin.marketplace.statusLocal', 'Local copy')}</option>
                </select>
              </div>

              {/* Loading spinner */}
              {loading && (
                <div className="flex items-center justify-center py-16">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
                </div>
              )}

              {/* Empty results state */}
              {!loading && items.length === 0 && (
                <div className="text-center py-16 bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700">
                  <p className="text-gray-500 dark:text-gray-400">
                    {t(
                      'admin.marketplace.noResults',
                      'No items found. Try adjusting your filters or refreshing your registries.'
                    )}
                  </p>
                </div>
              )}

              {/* Item grid and pagination */}
              {!loading && items.length > 0 && (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 mb-6">
                    {items.map(item => (
                      <MarketplaceItemCard
                        key={`${item.registryId}-${item.type}-${item.name}`}
                        item={item}
                        onClick={() => setSelectedItem(item)}
                        onAction={handleItemAction}
                      />
                    ))}
                  </div>

                  {/* Pagination controls */}
                  {(hasPrevious || nextCursor) && (
                    <div className="flex justify-center gap-2">
                      <button
                        disabled={!hasPrevious}
                        onClick={goPrevious}
                        className="px-3 py-1 border border-gray-300 dark:border-gray-600 rounded-sm text-sm disabled:opacity-50 text-gray-700 dark:text-gray-300"
                      >
                        &#x2190;
                      </button>
                      <span className="px-3 py-1 text-sm text-gray-600 dark:text-gray-400">
                        {page} / {Math.max(Math.ceil(total / 24), page)}
                      </span>
                      <button
                        disabled={!nextCursor}
                        onClick={() => goNext(nextCursor)}
                        className="px-3 py-1 border border-gray-300 dark:border-gray-600 rounded-sm text-sm disabled:opacity-50 text-gray-700 dark:text-gray-300"
                      >
                        &#x2192;
                      </button>
                    </div>
                  )}
                </>
              )}
            </>
          )}

          {/* Hidden from layout: total count display for accessibility */}
          {total > 0 && (
            <p className="sr-only">
              {total} {t('admin.marketplace.types.all', 'items')}
            </p>
          )}
        </div>
      </div>

      {/* Item detail slide-in panel */}
      {selectedItem && (
        <MarketplaceItemDetail
          item={selectedItem}
          onClose={() => setSelectedItem(null)}
          onAction={handleItemAction}
        />
      )}
    </>
  );
}

export default AdminMarketplacePage;
