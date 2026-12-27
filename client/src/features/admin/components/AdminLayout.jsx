// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  adminHomePath,
  canOpenAdminArea,
  isClosedAdminPath,
  isFullAdmin,
  isSinglePagesOnly
} from '../utils/adminAccess';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useAdminKeyboardShortcuts } from '../hooks/useAdminKeyboardShortcuts';
import useDarkMode from '../../../hooks/useDarkMode';
import useSurface from '../../../shared/hooks/useSurface';
import { Bars3Icon } from '@heroicons/react/24/outline';
import { useAdminAuth } from '../hooks/useAdminAuth';
import { useAuth } from '../../../shared/contexts/AuthContext';
import Icon from '../../../shared/components/Icon';
import { buildAppHref } from '../../../utils/runtimeBasePath';
import SkipLink from '../../../shared/components/SkipLink';
import AdminSidebar from './AdminSidebar';
import AdminCommandPalette from './AdminCommandPalette';
import AdminSecretRevealHost from './AdminSecretRevealHost';
import AdminShortcutsModal from './AdminShortcutsModal';
import AdminStorageAlert from './AdminStorageAlert';
import AdminDemoAccountsAlert from './AdminDemoAccountsAlert';
import AdminConfigConflictNotice from './AdminConfigConflictNotice';
import { SidebarProvider, useSidebar } from '../contexts/SidebarContext';
import { getAdminNavSections } from './AdminSidebarNavData';
import { usePlatformConfig } from '../../../shared/contexts/PlatformConfigContext';
import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';

function MobileTopbar() {
  const { t } = useTranslation();
  const { openMobile } = useSidebar();

  return (
    <div className="flex items-center h-12 px-4 border-b border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 shrink-0 md:hidden">
      <button
        type="button"
        onClick={openMobile}
        aria-label={t('admin.sidebar.openMenu', 'Open menu')}
        className="p-1.5 -ml-1.5 rounded-md text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800"
      >
        <Bars3Icon className="w-5 h-5" aria-hidden="true" />
      </button>
      <span className="ml-3 text-sm font-semibold text-gray-900 dark:text-gray-100">
        {t('admin.sidebar.adminPanel', 'Admin Panel')}
      </span>
    </div>
  );
}

function AdminLayoutInner() {
  const { t } = useTranslation();
  const { platformConfig } = usePlatformConfig();
  const featureFlags = useFeatureFlags();
  const location = useLocation();
  const { user } = useAuth();
  const mainRef = useRef(null);
  // A reviewer or a member of Governance only opens the pages of that right: no page
  // search, no g + letter jumps.
  const singlePagesOnly = isSinglePagesOnly(user);
  const { showCheatsheet, setShowCheatsheet } = useAdminKeyboardShortcuts({
    navigation: !singlePagesOnly
  });

  const adminPages = platformConfig?.admin?.pages || {};
  const showAdminPage = key => adminPages[key] !== false;
  const sections = getAdminNavSections({ t, showAdminPage, featureFlags });

  // Content admins may not call the full-admin endpoint behind the banner
  // (same test as the sidebar's content-admin filtering).
  // Nor may reviewers of approval requests (#4515): the banners are for full admins.
  const fullAdmin = isFullAdmin(user);

  // Note: content-admin filtering is handled in AdminSidebar;
  // we just need to provide all section IDs to SidebarProvider
  const sectionIds = sections.map(s => s.id);

  // Scroll main content to top on route change
  useEffect(() => {
    if (mainRef.current) {
      mainRef.current.scrollTop = 0;
    }
  }, [location.pathname]);

  return (
    <SidebarProvider sectionIds={sectionIds}>
      {/* Skip to admin content */}
      <SkipLink
        targetId="admin-main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:top-2 focus:left-2 focus:px-3 focus:py-2 focus:bg-white dark:focus:bg-gray-800 focus:text-indigo-600 focus:rounded-sm focus:shadow-lg focus:text-sm focus:font-medium"
      >
        {t('admin.skipToContent', 'Skip to content')}
      </SkipLink>

      <MobileTopbar />

      <div className="flex flex-1 min-h-0 overflow-hidden">
        <AdminSidebar />

        {/* `relative`: an absolutely positioned descendant (an `sr-only` label far down
            a long form) scrolls with this pane. Without it, the label stretches the
            shell, and `scrollIntoView` then scrolls the whole shell away. */}
        <main
          ref={mainRef}
          id="admin-main-content"
          className="relative flex-1 overflow-y-auto bg-gray-50 dark:bg-gray-950 focus:outline-hidden"
          tabIndex={-1}
        >
          <AdminStorageAlert
            enabled={fullAdmin}
            linkVisible={showAdminPage('system')}
            hidden={location.pathname.endsWith('/admin/system-resources')}
          />
          <AdminDemoAccountsAlert
            enabled={fullAdmin}
            authLinkVisible={showAdminPage('auth')}
            usersLinkVisible={showAdminPage('users')}
          />
          {isClosedAdminPath(user, location.pathname) ? (
            <Navigate to={adminHomePath(user)} replace />
          ) : (
            <Outlet />
          )}
        </main>
      </div>

      {!singlePagesOnly && <AdminCommandPalette entitySearch={fullAdmin} />}
      <AdminSecretRevealHost />
      <AdminShortcutsModal isOpen={showCheatsheet} onClose={() => setShowCheatsheet(false)} />
      <AdminConfigConflictNotice />
    </SidebarProvider>
  );
}

export default function AdminLayout() {
  const { t } = useTranslation();
  // Called here, not in AdminLayoutInner, so the loading and access screens below are themed
  // and styled as admin too: the saved light/dark preference is applied (and kept in step with
  // the sidebar's theme toggle), and `<html data-surface="admin">` scopes the admin's
  // form-control styles in App.css.
  useDarkMode();
  useSurface('admin');
  const { isAuthenticated, authRequired, isLoading } = useAdminAuth();
  const { user, isAuthenticated: userIsAuthenticated } = useAuth();
  // `useAdminAuth` does not ask again once someone is in: a member who takes themselves out
  // of Governance is out of the admin area at once.
  const lostAccess = Boolean(user) && isAuthenticated && !canOpenAdminArea(user);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center flex-1 bg-gray-50 dark:bg-gray-900">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600 mx-auto mb-4" />
          <p className="text-gray-600 dark:text-gray-400">
            {t('admin.checkingAuth', 'Checking authentication...')}
          </p>
        </div>
      </div>
    );
  }

  if ((authRequired && !isAuthenticated) || lostAccess) {
    return (
      <div className="flex items-center justify-center flex-1 bg-gray-50 dark:bg-gray-900">
        <div className="max-w-md w-full space-y-8 px-4">
          <div>
            <div className="mx-auto h-12 w-12 flex items-center justify-center rounded-full bg-red-100 dark:bg-red-900/30">
              <Icon name="shield-exclamation" className="h-6 w-6 text-red-700 dark:text-red-400" />
            </div>
            <h2 className="mt-6 text-center text-3xl font-extrabold text-gray-900 dark:text-gray-100">
              {t('admin.accessRequired', 'Admin Access Required')}
            </h2>
            <div className="mt-2 text-center text-sm text-gray-600 dark:text-gray-400">
              <p>
                {t(
                  'admin.accessRequiredDesc',
                  'Admin access requires authentication with admin privileges.'
                )}
              </p>
              {userIsAuthenticated ? (
                <p className="mt-1 text-red-600 dark:text-red-400">
                  {t(
                    'admin.noAdminAccess',
                    'Your account does not have admin access. Contact your administrator.'
                  )}
                </p>
              ) : (
                <p className="mt-1 text-blue-600 dark:text-blue-400">
                  {t(
                    'admin.pleaseLogin',
                    'Please log in with an admin account to access the admin panel.'
                  )}
                </p>
              )}
            </div>
          </div>
          <div className="mt-6 text-center">
            <a
              href={buildAppHref('/')}
              className="text-indigo-600 dark:text-indigo-400 hover:text-indigo-500 font-medium"
            >
              {userIsAuthenticated
                ? t('admin.sidebar.backToApp', 'Back to $t(product.nameShort)')
                : t('admin.returnToLogin', '← Return to login')}
            </a>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
      <AdminLayoutInner />
    </div>
  );
}
