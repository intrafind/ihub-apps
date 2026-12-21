// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Tabs from '../../../shared/components/Tabs';
import DocsLink from './DocsLink';
import useAdminPageAccess from '../hooks/useAdminPageAccess';

/**
 * Shared header (title + description + tabs) of the models area.
 *
 * Models and the providers that serve them are one job — make models available
 * to apps — so they share one sidebar entry and one tab bar, with how
 * "Automatic" picks among them (Routing) and the approval requests of people
 * it blocked. Each tab is its own route (`/admin/models`, `/admin/providers`,
 * `/admin/model-routing`, `/admin/routing-reviews`), which keeps
 * each deep-linkable and leaves every existing link working.
 *
 * @param {Object} props
 * @param {number} [props.modelCount] Count badge for the Models tab
 * @param {number} [props.providerCount] Count badge for the Providers tab
 * @param {number} [props.reviewCount] Open requests, as the Approval requests tab's badge
 * @param {React.ReactNode} [props.actions] The tab's primary actions, shown beside the title
 */
const TAB_PATHS = {
  models: '/admin/models',
  providers: '/admin/providers',
  routing: '/admin/model-routing',
  reviews: '/admin/routing-reviews'
};

function ModelsTabsHeader({ modelCount, providerCount, reviewCount, actions }) {
  const { t } = useTranslation();
  // Each page keeps its own permission (`admin.pages.models` / `admin.pages.providers`).
  const access = useAdminPageAccess();
  const location = useLocation();
  const navigate = useNavigate();

  const tabs = [
    ...(access.models
      ? [
          {
            id: 'models',
            label: t('admin.models.tabs.models', 'Models'),
            count: typeof modelCount === 'number' ? modelCount : undefined
          }
        ]
      : []),
    ...(access.providers
      ? [
          {
            id: 'providers',
            label: t('admin.models.tabs.providers', 'Providers'),
            count: typeof providerCount === 'number' ? providerCount : undefined
          }
        ]
      : []),
    // How "Automatic" picks a model: a page of the models area (`admin.pages.models`).
    ...(access.models ? [{ id: 'routing', label: t('admin.models.tabs.routing', 'Routing') }] : []),
    ...(access.models
      ? [
          {
            id: 'reviews',
            label: t('admin.models.tabs.reviews', 'Approval requests'),
            count: reviewCount > 0 ? reviewCount : undefined
          }
        ]
      : [])
  ];

  const activeId = location.pathname.startsWith('/admin/providers')
    ? 'providers'
    : location.pathname.startsWith('/admin/model-routing')
      ? 'routing'
      : location.pathname.startsWith('/admin/routing-reviews')
        ? 'reviews'
        : 'models';

  const handleChange = id => {
    if (id === activeId) return;
    navigate(TAB_PATHS[id] || '/admin/models');
  };

  return (
    <div className="mb-6">
      <div className="sm:flex sm:items-start sm:justify-between sm:gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-semibold text-gray-900 dark:text-gray-100">
              {t('admin.models.areaTitle', 'Models')}
            </h1>
            <DocsLink topic={activeId === 'reviews' ? 'routing' : activeId} />
          </div>
          <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
            {t(
              'admin.models.areaSubtitle',
              'Connect AI providers and choose the models your apps can use'
            )}
          </p>
        </div>
        {actions && <div className="mt-4 flex flex-wrap items-center gap-2 sm:mt-0">{actions}</div>}
      </div>
      {tabs.length > 1 && (
        <div className="mt-4">
          <Tabs
            tabs={tabs}
            activeId={activeId}
            onChange={handleChange}
            ariaLabel={t('admin.models.tabs.aria', 'Models sections')}
          />
        </div>
      )}
    </div>
  );
}

export default ModelsTabsHeader;
