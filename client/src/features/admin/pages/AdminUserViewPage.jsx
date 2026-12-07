// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useEffect } from 'react';
import { Link, useParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import {
  fetchAdminUserApps,
  fetchUserAppSettings,
  getAdminApiErrorMessage,
  makeAdminApiCall,
  saveUserAppSettings
} from '../../../api/adminApi';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';
import AdminLoadError from '../components/AdminLoadError';
import { DANGER_BUTTON_CLASS } from '../components/formStyles';
import { useConfirmAction } from '../hooks/useConfirmAction';
import { useListReturn } from '../hooks/useListReturn';

/**
 * Whether a personal app is shared with anyone.
 *
 * @param {Object} app - An item of `GET /api/admin/user-apps`.
 * @returns {boolean}
 */
const isShared = app =>
  app.sharedWith?.everyone === true || app.sharedWith?.users > 0 || app.sharedWith?.groups > 0;

function AdminUserViewPage() {
  const { t } = useTranslation();
  const { userId } = useParams();
  const navigate = useNavigate();
  const { returnTo, listState } = useListReturn('/admin/users');
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  // Captured once per mount — the static "days ago" label needs no live clock
  const [now] = useState(() => Date.now());
  // Which applications this user has granted access to. Best effort: OAuth
  // clients can be switched off entirely, in which case there is nothing to
  // show and the section stays hidden.
  const [connections, setConnections] = useState([]);
  // The personal apps this user owns, and whether an admin switched them all
  // off. Best effort and for full admins: null while unknown, and then the
  // section stays hidden.
  const [personalApps, setPersonalApps] = useState(null);
  const [appsBlocked, setAppsBlocked] = useState(false);
  const userAppsFeatureOn = useFeatureFlags().isEnabled('userApps', false);
  const { requestConfirm, dialogProps: confirmDialogProps } = useConfirmAction();

  useEffect(() => {
    const loadUser = async () => {
      try {
        setLoading(true);
        const response = await makeAdminApiCall('/admin/auth/users');
        const data = response.data;

        // Find the user by ID in the users object
        const userData = Object.values(data.users || {}).find(u => u.id === userId);
        if (!userData) {
          throw new Error('User not found');
        }

        setUser(userData);
      } catch (err) {
        setError(getAdminApiErrorMessage(err));
      } finally {
        setLoading(false);
      }
    };

    void loadUser();
  }, [userId]);

  useEffect(() => {
    // The list answers one page at a time: follow `nextCursor` until it is complete.
    const fetchConnections = async (cursor = null, collected = []) => {
      const query = new URLSearchParams({ userId });
      if (cursor) query.set('cursor', cursor);
      const response = await makeAdminApiCall(`/admin/oauth/connections?${query}`);
      const all = [...collected, ...(response.data?.items || [])];
      return response.data?.nextCursor ? fetchConnections(response.data.nextCursor, all) : all;
    };

    const loadConnections = async () => {
      try {
        setConnections(await fetchConnections());
      } catch {
        setConnections([]);
      }
    };

    void loadConnections();
  }, [userId]);

  useEffect(() => {
    let active = true;
    Promise.all([fetchAdminUserApps({ ownerId: userId }), fetchUserAppSettings()])
      .then(([items, settings]) => {
        if (!active) return;
        setPersonalApps({ count: items.length, shared: items.filter(isShared).length });
        setAppsBlocked((settings?.blockedOwners || []).includes(userId));
      })
      .catch(() => {
        if (active) setPersonalApps(null);
      });
    return () => {
      active = false;
    };
  }, [userId]);

  /**
   * Add the user to `blockedOwners`: their apps stop for everyone and they
   * cannot create new ones. The list is replaced as a whole, so it is read
   * again right before the write.
   */
  const blockPersonalApps = () =>
    requestConfirm({
      title: t('admin.userApps.user.block'),
      message: t('admin.userApps.user.blockBody'),
      confirmLabel: t('admin.userApps.disable.action'),
      danger: true,
      action: async () => {
        const current = await fetchUserAppSettings();
        const blockedOwners = [...new Set([...(current?.blockedOwners || []), userId])];
        const settings = await saveUserAppSettings({ blockedOwners });
        setAppsBlocked((settings?.blockedOwners || []).includes(userId));
      }
    });

  // With the feature off the section appears only when there is something to say.
  const showPersonalApps =
    personalApps !== null && (userAppsFeatureOn || personalApps.count > 0 || appsBlocked);

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-gray-950 flex items-center justify-center">
        <LoadingSpinner size="lg" />
      </div>
    );
  }

  if (error || !user) {
    return (
      <AdminLoadError
        title={t('common.error', 'Error')}
        message={error || t('admin.users.view.notFound', 'User not found')}
        action={null}
      />
    );
  }

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      <div className="mb-8">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-semibold text-gray-900 dark:text-gray-100">
              {t('admin.users.view.title', 'View User')}
            </h1>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
              {t('admin.users.view.description', 'View user details and permissions')}
            </p>
          </div>
          <div className="flex space-x-3">
            <button
              type="button"
              onClick={() => {
                const dataStr = JSON.stringify(user, null, 2);
                const dataUri =
                  'data:application/json;charset=utf-8,' + encodeURIComponent(dataStr);
                const exportFileDefaultName = `user-${user.username}.json`;
                const linkElement = document.createElement('a');
                linkElement.setAttribute('href', dataUri);
                linkElement.setAttribute('download', exportFileDefaultName);
                linkElement.click();
              }}
              className="inline-flex items-center px-4 py-2 border border-gray-300 dark:border-gray-600 shadow-xs text-sm font-medium rounded-md text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500"
            >
              <Icon name="download" className="h-4 w-4 mr-2" />
              {t('common.download', 'Download')}
            </button>
            <button
              onClick={() => navigate(`/admin/users/${userId}`, { state: listState })}
              className="inline-flex items-center px-4 py-2 border border-gray-300 dark:border-gray-600 shadow-xs text-sm font-medium rounded-md text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500"
            >
              <Icon name="edit" className="h-4 w-4 mr-2" />
              {t('admin.users.view.edit', 'Edit User')}
            </button>
            <button
              onClick={() => navigate(returnTo)}
              className="inline-flex items-center px-4 py-2 border border-gray-300 dark:border-gray-600 shadow-xs text-sm font-medium rounded-md text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 hover:bg-gray-50 dark:hover:bg-gray-700 focus:outline-hidden focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500"
            >
              <Icon name="arrow-left" className="h-4 w-4 mr-2" />
              {t('admin.users.view.backToList', 'Back to Users')}
            </button>
          </div>
        </div>
      </div>

      {/* Read-only user information */}
      <div className="bg-white dark:bg-gray-800 shadow-xs rounded-lg border border-gray-200 dark:border-gray-700">
        {/* User Avatar and Basic Info */}
        <div className="px-6 py-6 border-b border-gray-200 dark:border-gray-700">
          <div className="flex items-center space-x-4">
            <div className="shrink-0 h-20 w-20">
              <div className="h-20 w-20 rounded-full bg-gray-300 dark:bg-gray-600 flex items-center justify-center">
                <Icon name="user" size="lg" className="text-gray-600 dark:text-gray-300" />
              </div>
            </div>
            <div className="flex-1">
              <h2 className="text-2xl font-bold text-gray-900 dark:text-gray-100">
                {user.name || user.username}
              </h2>
              <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">@{user.username}</p>
              <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">{user.email}</p>
            </div>
            <div>
              <span
                className={`inline-flex items-center px-3 py-1 rounded-full text-sm font-medium ${
                  user.active !== false
                    ? 'bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-300'
                    : 'bg-red-100 dark:bg-red-900/30 text-red-800 dark:text-red-300'
                }`}
              >
                {user.active !== false ? 'Active' : 'Inactive'}
              </span>
            </div>
          </div>
        </div>

        {/* Basic Information Section */}
        <div className="px-6 py-6 border-b border-gray-200 dark:border-gray-700">
          <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mb-4">
            {t('admin.users.view.basicInfo', 'Basic Information')}
          </h3>
          <dl className="grid grid-cols-1 gap-x-4 gap-y-6 sm:grid-cols-2">
            <div>
              <dt className="text-sm font-medium text-gray-500 dark:text-gray-400">
                {t('admin.users.view.username', 'Username')}
              </dt>
              <dd className="mt-1 text-sm text-gray-900 dark:text-gray-100">{user.username}</dd>
            </div>
            <div>
              <dt className="text-sm font-medium text-gray-500 dark:text-gray-400">
                {t('admin.users.view.email', 'Email')}
              </dt>
              <dd className="mt-1 text-sm text-gray-900 dark:text-gray-100">{user.email || '-'}</dd>
            </div>
            <div>
              <dt className="text-sm font-medium text-gray-500 dark:text-gray-400">
                {t('admin.users.view.fullName', 'Full Name')}
              </dt>
              <dd className="mt-1 text-sm text-gray-900 dark:text-gray-100">{user.name || '-'}</dd>
            </div>
            <div>
              <dt className="text-sm font-medium text-gray-500 dark:text-gray-400">
                {t('admin.users.view.userId', 'User ID')}
              </dt>
              <dd className="mt-1 text-sm text-gray-900 dark:text-gray-100 font-mono text-xs">
                {user.id}
              </dd>
            </div>
          </dl>
        </div>

        {/* Authentication Section */}
        <div className="px-6 py-6 border-b border-gray-200 dark:border-gray-700">
          <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mb-4">
            {t('admin.users.view.authentication', 'Authentication')}
          </h3>
          <dl className="grid grid-cols-1 gap-x-4 gap-y-6 sm:grid-cols-2">
            <div>
              <dt className="text-sm font-medium text-gray-500 dark:text-gray-400">
                {t('admin.users.view.authMethods', 'Auth Methods')}
              </dt>
              <dd className="mt-2 flex flex-wrap gap-2">
                {(user.authMethods || ['local']).map((method, index) => (
                  <span
                    key={index}
                    className={`inline-flex items-center px-3 py-1 rounded-full text-xs font-medium ${
                      method === 'local'
                        ? 'bg-gray-100 dark:bg-gray-700 text-gray-800 dark:text-gray-200'
                        : method === 'oidc'
                          ? 'bg-blue-100 dark:bg-blue-900/30 text-blue-800 dark:text-blue-300'
                          : 'bg-purple-100 dark:bg-purple-900/30 text-purple-800 dark:text-purple-300'
                    }`}
                  >
                    <Icon
                      name={method === 'local' ? 'key' : method === 'oidc' ? 'globe' : 'shield'}
                      size="xs"
                      className="mr-1"
                    />
                    {method.toUpperCase()}
                  </span>
                ))}
              </dd>
            </div>
            <div>
              <dt className="text-sm font-medium text-gray-500 dark:text-gray-400">
                {t('admin.users.view.status', 'Status')}
              </dt>
              <dd className="mt-2">
                <span
                  className={`inline-flex items-center px-3 py-1 rounded-full text-sm font-medium ${
                    user.active !== false
                      ? 'bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-300'
                      : 'bg-red-100 dark:bg-red-900/30 text-red-800 dark:text-red-300'
                  }`}
                >
                  {user.active !== false
                    ? t('admin.users.view.active', 'Active')
                    : t('admin.users.view.inactive', 'Inactive')}
                </span>
              </dd>
            </div>
            {user.oidcData && (
              <div>
                <dt className="text-sm font-medium text-gray-500 dark:text-gray-400">
                  {t('admin.users.view.oidcProvider', 'OIDC Provider')}
                </dt>
                <dd className="mt-1 text-sm text-gray-900 dark:text-gray-100">
                  {user.oidcData.provider || '-'}
                </dd>
              </div>
            )}
          </dl>
        </div>

        {/* Groups Section */}
        <div className="px-6 py-6 border-b border-gray-200 dark:border-gray-700">
          <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mb-4">
            {t('admin.users.view.groups', 'Groups & Permissions')}
          </h3>
          <div>
            <dt className="text-sm font-medium text-gray-500 dark:text-gray-400 mb-2">
              {t('admin.users.view.internalGroups', 'Internal Groups')}
            </dt>
            <dd className="flex flex-wrap gap-2">
              {user.internalGroups && user.internalGroups.length > 0 ? (
                user.internalGroups.map((group, index) => (
                  <span
                    key={index}
                    className="inline-flex items-center px-3 py-1 rounded-full text-sm font-medium bg-blue-100 dark:bg-blue-900/30 text-blue-800 dark:text-blue-300"
                  >
                    {group}
                  </span>
                ))
              ) : (
                <span className="text-sm text-gray-500 dark:text-gray-400">
                  {t('admin.users.view.noGroups', 'No groups assigned')}
                </span>
              )}
            </dd>
          </div>
        </div>

        {/* Activity Section */}
        <div className="px-6 py-6">
          <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mb-4">
            {t('admin.users.view.activity', 'Activity')}
          </h3>
          <dl className="grid grid-cols-1 gap-x-4 gap-y-6 sm:grid-cols-2">
            <div>
              <dt className="text-sm font-medium text-gray-500 dark:text-gray-400">
                {t('admin.users.view.createdAt', 'Created At')}
              </dt>
              <dd className="mt-1 text-sm text-gray-900 dark:text-gray-100">
                {user.createdAt ? new Date(user.createdAt).toLocaleString() : '-'}
              </dd>
            </div>
            <div>
              <dt className="text-sm font-medium text-gray-500 dark:text-gray-400">
                {t('admin.users.view.lastActive', 'Last Active')}
              </dt>
              <dd className="mt-1 text-sm text-gray-900 dark:text-gray-100">
                {user.lastActiveDate ? (
                  <div className="flex flex-col">
                    <span>{new Date(user.lastActiveDate).toLocaleString()}</span>
                    <span className="text-xs text-gray-500 dark:text-gray-400">
                      {Math.floor((now - new Date(user.lastActiveDate)) / (1000 * 60 * 60 * 24))}{' '}
                      {t('admin.users.view.daysAgo', 'days ago')}
                    </span>
                  </div>
                ) : (
                  t('admin.users.view.never', 'Never')
                )}
              </dd>
            </div>
            <div>
              <dt className="text-sm font-medium text-gray-500 dark:text-gray-400">
                {t('admin.users.view.lastModified', 'Last Modified')}
              </dt>
              <dd className="mt-1 text-sm text-gray-900 dark:text-gray-100">
                {user.updatedAt ? new Date(user.updatedAt).toLocaleString() : '-'}
              </dd>
            </div>
          </dl>
        </div>

        {/* Personal apps of this user, and the switch that stops them all */}
        {showPersonalApps && (
          <div className="px-6 py-6 border-t border-gray-200 dark:border-gray-700">
            <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100 mb-4">
              {t('admin.userApps.tab')}
            </h3>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Link
                to={`/admin/apps?tab=personal&owner=${encodeURIComponent(userId)}`}
                className="text-sm text-indigo-600 dark:text-indigo-400 hover:underline"
              >
                {t('admin.userApps.user.count', {
                  count: personalApps.count,
                  shared: personalApps.shared
                })}
              </Link>
              {appsBlocked ? (
                <span className="text-sm text-amber-800 dark:text-amber-300">
                  {t('admin.userApps.user.blocked')}
                </span>
              ) : (
                <button type="button" onClick={blockPersonalApps} className={DANGER_BUTTON_CLASS}>
                  {t('admin.userApps.user.block')}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Connected applications — the OAuth grants this user has given */}
        {connections.length > 0 && (
          <div className="px-6 py-6 border-t border-gray-200 dark:border-gray-700">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-medium text-gray-900 dark:text-gray-100">
                {t('admin.users.view.connections', 'Connected applications')}
              </h3>
              <button
                onClick={() =>
                  navigate(`/admin/oauth/connections?user=${encodeURIComponent(userId)}`)
                }
                className="text-sm text-indigo-600 dark:text-indigo-400 hover:underline"
              >
                {t('admin.users.view.manageConnections', 'Manage')}
              </button>
            </div>
            <ul className="divide-y divide-gray-200 dark:divide-gray-700">
              {connections.map(connection => (
                <li key={connection.clientId} className="py-3">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-medium text-gray-900 dark:text-gray-100">
                      {connection.clientName}
                    </span>
                    {connection.clientHost && (
                      <span className="text-xs font-mono text-gray-500 dark:text-gray-400">
                        {connection.clientHost}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-gray-500 dark:text-gray-400 break-all">
                    {connection.scopes.join(' ')}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <ConfirmDialog {...confirmDialogProps} />
    </div>
  );
}

export default AdminUserViewPage;
