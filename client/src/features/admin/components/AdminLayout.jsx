// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Outlet, useLocation } from 'react-router-dom';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useAdminKeyboardShortcuts } from '../hooks/useAdminKeyboardShortcuts';
import useDarkMode from '../../../hooks/useDarkMode';
import useSurface from '../../../shared/hooks/useSurface';
import { useAdminAuth } from '../hooks/useAdminAuth';
import { useAuth } from '../../../shared/contexts/AuthContext';
import Icon from '../../../shared/components/Icon';
import { buildPath } from '../../../utils/runtimeBasePath';
import AdminCommandPalette from './AdminCommandPalette';
import AdminSecretRevealHost from './AdminSecretRevealHost';
import AdminShortcutsModal from './AdminShortcutsModal';
import AdminStorageAlert from './AdminStorageAlert';
import AdminDemoAccountsAlert from './AdminDemoAccountsAlert';
import AdminConfigConflictNotice from './AdminConfigConflictNotice';
import { usePlatformConfig } from '../../../shared/contexts/PlatformConfigContext';

function AdminLayoutInner() {
  const { platformConfig } = usePlatformConfig();
  const location = useLocation();
  const { user } = useAuth();
  const mainRef = useRef(null);
  const { showCheatsheet, setShowCheatsheet } = useAdminKeyboardShortcuts();

  const adminPages = platformConfig?.admin?.pages || {};
  const showAdminPage = key => adminPages[key] !== false;

  // Content admins may not call the full-admin endpoint behind the banner
  // (same test as the sidebar's content-admin filtering).
  const isContentAdminOnly = Boolean(
    user?.permissions?.contentAdmin && !user?.permissions?.adminAccess && !user?.isAdmin
  );

  // Scroll main content to top on route change
  useEffect(() => {
    if (mainRef.current) {
      mainRef.current.scrollTop = 0;
    }
  }, [location.pathname]);

  return (
    <>
      {/* The admin navigation is the shell's area panel (AdminPanel); the shell's
          skip link targets this <main>. */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        <main
          ref={mainRef}
          id="admin-main-content"
          data-f6-region="main"
          className="flex-1 overflow-y-auto bg-gray-50 dark:bg-gray-950 focus:outline-hidden"
          tabIndex={-1}
        >
          <AdminStorageAlert
            enabled={!isContentAdminOnly}
            linkVisible={showAdminPage('system')}
            hidden={location.pathname.endsWith('/admin/system-resources')}
          />
          <AdminDemoAccountsAlert
            enabled={!isContentAdminOnly}
            authLinkVisible={showAdminPage('auth')}
            usersLinkVisible={showAdminPage('users')}
          />
          <Outlet />
        </main>
      </div>

      <AdminCommandPalette />
      <AdminSecretRevealHost />
      <AdminShortcutsModal isOpen={showCheatsheet} onClose={() => setShowCheatsheet(false)} />
      <AdminConfigConflictNotice />
    </>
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
  const { isAuthenticated: userIsAuthenticated } = useAuth();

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

  if (authRequired && !isAuthenticated) {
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
          {!userIsAuthenticated && (
            <div className="mt-6 text-center">
              <a
                href={buildPath('/')}
                className="text-indigo-600 dark:text-indigo-400 hover:text-indigo-500 font-medium"
              >
                {t('admin.returnToLogin', '← Return to login')}
              </a>
            </div>
          )}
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
