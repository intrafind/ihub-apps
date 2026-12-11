// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useRef, useEffect, useCallback } from 'react';
import MyUsagePanel from '../../../shared/components/MyUsagePanel';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../shared/contexts/AuthContext';
import { usePlatformConfig } from '../../../shared/contexts/PlatformConfigContext';
import { useFeatureFlags } from '../../../shared/hooks/useFeatureFlags';
import { useKeyboardNavigation } from '../../../shared/hooks/useKeyboardNavigation';
import useContrastPreference from '../../../shared/hooks/useContrastPreference';
import { useUIConfig } from '../../../shared/contexts/UIConfigContext';
import Icon from '../../../shared/components/Icon';
import { Link } from 'react-router-dom';

/**
 * UserAuthMenu component - A unified user authentication menu that supports multiple variants
 * @param {Object} props - Component props
 * @param {'header' | 'sidebar' | 'rail'} props.variant - The visual variant of the menu (default:
 *   'header'); `rail` is the 32 px avatar at the bottom of the shell's family rail
 * @param {string} props.className - Additional CSS classes to apply to the root element
 * @returns {JSX.Element|null} The user authentication menu component
 */
export default function UserAuthMenu({
  variant = 'header',
  className = '',
  collapsed: collapsedProp = false
}) {
  // The shell's rail is the narrowest place: an avatar only, the menu opens to the right.
  const isRail = variant === 'rail';
  const collapsed = collapsedProp || isRail;
  const { t } = useTranslation();
  const { user, isAuthenticated, logout, authConfig } = useAuth();
  const { platformConfig } = usePlatformConfig();
  const featureFlags = useFeatureFlags();
  const { uiConfig } = useUIConfig();
  const { isMore: enhancedContrast, toggle: toggleEnhancedContrast } = useContrastPreference();
  // Only the IntraFind look has an enhanced-contrast variant (styles/looks/intrafind.css).
  const offersEnhancedContrast = uiConfig?.look === 'intrafind';
  const [showDropdown, setShowDropdown] = useState(false);
  const [showAllGroups, setShowAllGroups] = useState(false);
  const dropdownRef = useRef(null);
  const menuRef = useRef(null);

  /**
   * Handles selecting a menu item via keyboard (Enter/Space): activates the
   * element that has the focus. The index the navigation hook passes counts
   * every focusable element (the "+N more" groups button too), so looking it up
   * in the list of menu items could press a different item, such as Sign Out.
   */
  const handleMenuSelect = useCallback(() => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && menuRef.current?.contains(focused)) focused.click();
  }, []);

  /** Handles closing the dropdown via Escape key */
  const handleMenuClose = useCallback(() => {
    setShowDropdown(false);
    setShowAllGroups(false);
  }, []);

  useKeyboardNavigation(menuRef, {
    isActive: showDropdown,
    onSelect: handleMenuSelect,
    onClose: handleMenuClose
  });

  const authMode = authConfig?.authMode || 'anonymous';
  const allowAnonymous = authConfig?.anonymousAuth?.enabled !== false;

  // Calculate user initials for sidebar variant
  const displayName = user?.name || user?.email || user?.username || user?.id || 'User';
  const initials = displayName
    .split(' ')
    .map(n => n[0])
    .join('')
    .toUpperCase()
    .slice(0, 2);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = event => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setShowDropdown(false);
        setShowAllGroups(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  // Don't show anything in proxy mode - authentication is handled externally
  if (authMode === 'proxy') {
    return null;
  }

  // Check if any authentication methods are actually enabled
  const hasEnabledAuthMethods =
    authConfig?.authMethods?.local?.enabled ||
    authConfig?.authMethods?.oidc?.enabled ||
    authConfig?.authMethods?.proxy?.enabled ||
    authConfig?.authMethods?.ldap?.enabled ||
    authConfig?.authMethods?.ntlm?.enabled;

  // Don't show login options when in anonymous-only mode
  // This happens when anonymousAuth is enabled and no auth methods are enabled
  if (allowAnonymous && !hasEnabledAuthMethods) {
    return null;
  }

  const handleLoginClick = () => {
    setShowDropdown(false);
    setShowAllGroups(false);
    // The auth gate is the single login dialog for the whole app (it handles
    // every auth method). Open it as a dismissible overlay when anonymous
    // access is allowed; otherwise open the non-dismissible full-page gate so
    // closing it can't reveal an app the user isn't permitted to use.
    if (window.__authGate) {
      window.__authGate.show({ overlay: allowAnonymous });
    } else {
      // The gate is inlined on every index.html entry, so this should not
      // happen where UserAuthMenu renders. Warn instead of failing silently.
      console.warn('Auth gate is unavailable; cannot open the login dialog.');
    }
  };

  const handleLogout = () => {
    logout();
    setShowDropdown(false);
    setShowAllGroups(false);
  };

  // Sidebar variant for anonymous visitors: the sidebar is the only navigation
  // on regular pages, so it must offer a way to sign in. A plain button opens
  // the auth gate directly (the anonymous dropdown card is a header affordance).
  if ((variant === 'sidebar' || isRail) && (!isAuthenticated || !user || user.id === 'anonymous')) {
    const signIn = t('auth.menu.signIn', 'Sign In');
    return (
      <div className={className}>
        <button
          type="button"
          onClick={handleLoginClick}
          title={signIn}
          aria-label={collapsed ? signIn : undefined}
          className={
            collapsed
              ? 'w-10 h-10 flex items-center justify-center rounded-xl text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors'
              : 'flex items-center gap-2.5 w-full px-3 py-2 rounded-lg text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors text-left'
          }
        >
          <Icon name="login" size="sm" className="text-gray-500 dark:text-gray-400 flex-none" />
          {!collapsed && <span className="truncate">{signIn}</span>}
        </button>
      </div>
    );
  }

  // Use the backend-calculated isAdmin flag instead of hardcoded group names.
  // Content admins (permissions.contentAdmin) aren't full admins (isAdmin) but
  // must still reach the admin area to manage apps/prompts/projects (issue #1923).
  const isAdmin = user?.isAdmin === true;
  const isContentAdmin = user?.permissions?.contentAdmin === true;
  const canAccessAdmin = isAdmin || isContentAdmin;

  return (
    <div className={`relative ${className}`} ref={dropdownRef}>
      {/* User menu button */}
      <button
        onClick={() => setShowDropdown(!showDropdown)}
        className={
          variant === 'header'
            ? 'flex items-center space-x-2 text-white hover:text-white/80 focus:outline-hidden'
            : isRail
              ? 'flex items-center justify-center w-10 h-10 rounded-full hover:bg-sunken-hover transition-colors'
              : 'flex items-center space-x-2 p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 focus:outline-hidden focus:ring-2 focus:ring-action-ring transition-colors w-full min-w-0'
        }
        aria-expanded={showDropdown}
        aria-haspopup="true"
      >
        {isAuthenticated ? (
          <>
            {variant === 'header' ? (
              <>
                <div className="w-8 h-8 bg-white/20 rounded-full flex items-center justify-center">
                  <Icon name="user" size="sm" className="text-white" />
                </div>
                <span className="hidden md:block text-sm">
                  {user?.name || user?.username || 'User'}
                </span>
              </>
            ) : (
              <>
                {/* The sidebar button is named by its content: a visually
                    hidden prefix, then the initials, name and e-mail as shown.
                    An aria-label that paraphrased them would not contain the
                    visible text (WCAG 2.5.3, axe label-content-name-mismatch). */}
                <span className="sr-only">{t('auth.userMenu', 'User menu')}: </span>
                <div className="w-8 h-8 bg-action text-action-fg rounded-full flex items-center justify-center text-sm font-medium flex-none">
                  {initials}
                </div>
                {collapsed && <span className="sr-only">{displayName}</span>}
                {!collapsed && (
                  <div className="hidden sm:block text-left min-w-0">
                    <div className="text-sm font-medium text-gray-900 dark:text-gray-100 truncate">
                      {displayName}
                    </div>
                    {user?.email && user.email !== displayName && (
                      <div className="text-xs text-gray-500 dark:text-gray-400 truncate">
                        {user.email}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </>
        ) : (
          <>
            <Icon
              name="user"
              size="md"
              className={variant === 'header' ? 'text-white' : 'text-gray-600'}
            />
            <span
              className={variant === 'header' ? 'hidden md:block text-sm' : 'text-sm text-gray-600'}
            >
              Login
            </span>
          </>
        )}
        {!collapsed && (
          <Icon
            name="chevron-down"
            size="sm"
            className={`transition-transform duration-200 ${showDropdown ? 'rotate-180' : ''} ${variant === 'header' ? 'text-white' : 'text-gray-500'}`}
          />
        )}
      </button>

      {/* Dropdown menu */}
      {showDropdown && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={t('auth.userMenu', 'User menu')}
          className={
            isRail
              ? 'absolute bottom-0 left-full ml-2 w-64 bg-surface rounded-lg shadow-xl border border-line py-1 z-50'
              : variant === 'sidebar'
                ? // In the sidebar the trigger sits at the very bottom, so the menu
                  // floats upward instead of pushing the layout (which would happen
                  // if it opened downward off-screen). When the rail is collapsed it
                  // gets a fixed width and floats over the content to the right.
                  // Use a comfortable fixed width anchored to the left so the menu
                  // floats over the page content instead of being squeezed into
                  // the (now narrower) account row.
                  `absolute bottom-full mb-2 left-0 w-64 bg-white dark:bg-gray-800 rounded-lg shadow-xl border border-gray-200 dark:border-gray-700 py-1 z-50`
                : 'absolute right-0 mt-2 w-64 bg-white dark:bg-gray-800 rounded-lg shadow-lg border border-gray-200 dark:border-gray-700 py-1 z-50'
          }
        >
          {isAuthenticated ? (
            <>
              {/* User info */}
              <div className="px-4 py-3 border-b border-gray-100 dark:border-gray-700">
                <div className="text-sm font-medium text-gray-900 dark:text-gray-100">
                  {displayName}
                </div>
                {user?.email && (
                  <div className="text-sm text-gray-500 dark:text-gray-400">{user.email}</div>
                )}
                {user?.groups && user.groups.length > 0 && (
                  <div className="flex flex-wrap gap-1 mt-2">
                    {(showAllGroups ? user.groups : user.groups.slice(0, 3)).map((group, index) => (
                      <span
                        key={index}
                        className="inline-flex items-center px-2 py-1 rounded-full text-xs font-medium bg-chip text-chip-fg"
                      >
                        {group}
                      </span>
                    ))}
                    {user.groups.length > 3 && (
                      <button
                        onClick={e => {
                          e.preventDefault();
                          setShowAllGroups(!showAllGroups);
                        }}
                        className="inline-flex items-center px-2 py-1 rounded-full text-xs font-medium bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors"
                      >
                        {showAllGroups ? 'Show less' : `+${user.groups.length - 3} more`}
                      </button>
                    )}
                  </div>
                )}
                {user?.authMethod && (
                  <div className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                    via {user.authMethod}
                  </div>
                )}
              </div>

              {/* Tokens used and the budget closest to its limit */}
              <div className="border-b border-gray-200 px-4 py-3 dark:border-gray-700">
                <MyUsagePanel />
              </div>

              {/* Menu items */}
              <div className="py-1">
                {/* Usage and limits */}
                <Link
                  to="/settings/usage"
                  role="menuitem"
                  tabIndex={-1}
                  className="flex items-center px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
                  onClick={() => {
                    setShowDropdown(false);
                    setShowAllGroups(false);
                  }}
                >
                  <Icon
                    name="chart-bar"
                    size="sm"
                    className="mr-3 text-gray-500 dark:text-gray-400"
                  />
                  {t('auth.menu.usage', 'Usage')}
                </Link>

                {/* Integrations */}
                {featureFlags.isEnabled('integrations', true) &&
                  (platformConfig?.cloudStorage?.enabled || platformConfig?.jira?.enabled) && (
                    <Link
                      to="/settings/integrations"
                      role="menuitem"
                      tabIndex={-1}
                      className="flex items-center px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
                      onClick={() => {
                        setShowDropdown(false);
                        setShowAllGroups(false);
                      }}
                    >
                      <Icon
                        name="link"
                        size="sm"
                        className="mr-3 text-gray-500 dark:text-gray-400"
                      />
                      {t('auth.menu.integrations', 'Integrations')}
                    </Link>
                  )}

                {/* Admin Panel */}
                {canAccessAdmin && (
                  <Link
                    to="/admin"
                    role="menuitem"
                    tabIndex={-1}
                    className="flex items-center px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
                    onClick={() => {
                      setShowDropdown(false);
                      setShowAllGroups(false);
                    }}
                  >
                    <Icon
                      name="settings"
                      size="sm"
                      className="mr-3 text-gray-500 dark:text-gray-400"
                    />
                    {t('auth.menu.adminPanel', 'Admin Panel')}
                  </Link>
                )}

                {/* Enhanced contrast: a choice of this browser, not of the account */}
                {offersEnhancedContrast && (
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={enhancedContrast}
                    tabIndex={-1}
                    onClick={toggleEnhancedContrast}
                    className="flex items-center w-full px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 text-left" // palette-ok: fixed-colour menu panel (bg-white dark:bg-gray-800), same pair as its other items
                  >
                    <Icon
                      name="eye"
                      size="sm"
                      className="mr-3 text-gray-500 dark:text-gray-400 flex-none" // palette-ok: fixed-colour menu panel (bg-white dark:bg-gray-800), same pair as its other items
                    />
                    <span className="flex-1">
                      {t('auth.menu.enhancedContrast', 'Enhanced contrast')}
                    </span>
                    <Icon
                      name="check"
                      size="sm"
                      className={`ml-3 flex-none text-primary-fg ${enhancedContrast ? '' : 'invisible'}`}
                    />
                  </button>
                )}

                {/* Logout */}
                <button
                  role="menuitem"
                  tabIndex={-1}
                  onClick={handleLogout}
                  className="flex items-center w-full px-4 py-2 text-sm text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/30"
                >
                  <Icon name="logout" size="sm" className="mr-3 text-red-400 flex-none" />
                  {t('auth.menu.signOut', 'Sign Out')}
                </button>
              </div>
            </>
          ) : (
            <>
              {/* Anonymous user */}
              <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-700">
                <div className="flex items-center space-x-3">
                  <div className="w-10 h-10 bg-gray-300 dark:bg-gray-600 rounded-full flex items-center justify-center">
                    <Icon name="user" size="md" className="text-gray-600 dark:text-gray-300" />
                  </div>
                  <div>
                    <p className="text-sm font-medium text-gray-900 dark:text-gray-100">
                      Anonymous User
                    </p>
                    <p className="text-sm text-gray-500 dark:text-gray-400">Not signed in</p>
                  </div>
                </div>
              </div>

              <button
                role="menuitem"
                tabIndex={-1}
                onClick={handleLoginClick}
                className="flex items-center w-full px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700"
              >
                <Icon name="login" size="sm" className="mr-3 text-gray-500 dark:text-gray-400" />
                {t('auth.menu.signIn', 'Sign In')}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
