// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  MagnifyingGlassIcon
} from '@heroicons/react/24/outline';
import { useSidebar } from '../contexts/SidebarContext';
import { getAdminNavSections } from './AdminSidebarNavData';
import { usePlatformConfig } from '../../../shared/contexts/PlatformConfigContext';
import { useAuth } from '../../../shared/contexts/AuthContext';
import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';
import useIntegrationRequestCount from '../hooks/useIntegrationRequestCount';
import { ACTIVE_MARKER, ACTIVE_ROW_WEIGHT } from '../../../shared/components/shell/navStyles';

// Sections visible to content-admin-only users
const CONTENT_ADMIN_SECTIONS = new Set(['overview', 'aiWorkspace']);
// Items within aiWorkspace visible to content-admin-only users
const CONTENT_ADMIN_ITEMS = new Set(['apps', 'prompts', 'projects']);

/** A count next to a nav item (open requests an admin has to decide), with its meaning for screen readers. */
function NavBadge({ item, isCollapsed }) {
  if (!item.badge && !item.badgeText) return null;
  // `badgeText` is a state word (the EU AI Act "Off"), amber; a count is indigo.
  const text = item.badgeText || (item.badge > 99 ? '99+' : String(item.badge));
  const tone = item.badgeText
    ? 'bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-200'
    : 'bg-indigo-600 text-white';
  return (
    <span
      className={
        isCollapsed
          ? `absolute -top-1 -right-1 min-w-4 h-4 px-1 rounded-full ${tone} text-xs leading-4 text-center font-semibold`
          : `ml-auto min-w-5 h-5 px-1.5 rounded-full ${tone} text-xs leading-5 text-center font-semibold`
      }
      data-testid={`nav-badge-${item.key}`}
    >
      <span aria-hidden="true">{text}</span>
      <span className="sr-only">{item.badgeLabel || text}</span>
    </span>
  );
}

function NavItem({ item, onNavigate }) {
  const location = useLocation();
  const isActive =
    item.href === '/admin'
      ? location.pathname === '/admin'
      : [item.href, ...(item.activeFor || [])].some(href => location.pathname.startsWith(href));

  const Icon = item.icon;

  return (
    <Link
      to={item.href}
      onClick={onNavigate}
      aria-current={isActive ? 'page' : undefined}
      className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm transition-colors ${
        isActive
          ? `bg-primary-subtle text-primary-fg ${ACTIVE_ROW_WEIGHT} ${ACTIVE_MARKER}`
          : 'text-fg-secondary hover:bg-sunken-hover hover:text-fg'
      }`}
    >
      <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
      <span>{item.label}</span>
      <NavBadge item={item} isCollapsed={false} />
    </Link>
  );
}

function SectionHeader({ section, isExpanded, onToggle }) {
  const Icon = section.icon;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={isExpanded}
      className="flex items-center w-full px-3 py-2 text-xs font-semibold uppercase tracking-wider text-fg-muted hover:text-fg transition-colors gap-1.5"
    >
      <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span className="flex-1 text-left">{section.label}</span>
      {isExpanded ? (
        <ChevronDownIcon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      ) : (
        <ChevronRightIcon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      )}
    </button>
  );
}

function SidebarContent({ sections, onNavigate }) {
  const location = useLocation();
  const { expandedSections, toggleSection, expandSection } = useSidebar();

  // Auto-expand section containing active route
  useEffect(() => {
    for (const section of sections) {
      if (
        section.items.some(item =>
          item.href === '/admin'
            ? location.pathname === '/admin'
            : location.pathname.startsWith(item.href)
        )
      ) {
        expandSection(section.id);
        break;
      }
    }
  }, [location.pathname, sections, expandSection]);

  return (
    <div className="flex-1 overflow-y-auto py-2 space-y-1 scrollbar-thin">
      {sections.map(section => {
        if (section.items.length === 0) return null;

        // Single-item sections (like Overview and Integrations): the item without a header
        if (section.items.length === 1) {
          return (
            <div key={section.id} className="px-2">
              <NavItem item={section.items[0]} onNavigate={onNavigate} />
            </div>
          );
        }

        const isExpanded = expandedSections.has(section.id);
        return (
          <div key={section.id} className="px-2">
            <SectionHeader
              section={section}
              isExpanded={isExpanded}
              onToggle={() => toggleSection(section.id)}
            />
            {isExpanded && (
              <div className="space-y-0.5 mt-0.5 ml-2">
                {section.items.map(item => (
                  <NavItem key={item.key} item={item} onNavigate={onNavigate} />
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * The admin navigation: the content of the shell's area panel while the Admin
 * rail item is active. The admin search (Cmd+K) at the top, then the sections
 * of `AdminSidebarNavData.js`; content admins see only theirs.
 *
 * The shell's rail does what the old sidebar's own rail, brand and "Back to
 * iHub" link did.
 *
 * @param {Object} props
 * @param {() => void} [props.onNavigate] - Called when a link was followed (closes the drawer or the overlay).
 * @returns {JSX.Element}
 */
export default function AdminSidebar({ onNavigate }) {
  const { t } = useTranslation();
  const { platformConfig } = usePlatformConfig();
  const { user } = useAuth();
  const featureFlags = useFeatureFlags();

  const adminPages = platformConfig?.admin?.pages || {};
  const showAdminPage = key => adminPages[key] !== false;

  // Check if user is content-admin-only (has contentAdmin but not full adminAccess)
  const isContentAdminOnly =
    user?.permissions?.contentAdmin && !user?.permissions?.adminAccess && !user?.isAdmin;

  // Open integration requests (#2926); only full admins can read the queue.
  const openIntegrationRequests = useIntegrationRequestCount(Boolean(user) && !isContentAdminOnly);

  let sections = getAdminNavSections({
    t,
    showAdminPage,
    featureFlags,
    badges: {
      integrations: openIntegrationRequests,
      euAiActOff: platformConfig?.euAiAct?.enabled === false
    }
  });

  // Filter sections for content-admin-only users
  if (isContentAdminOnly) {
    sections = sections
      .filter(s => CONTENT_ADMIN_SECTIONS.has(s.id))
      .map(s => {
        if (s.id === 'aiWorkspace') {
          return { ...s, items: s.items.filter(item => CONTENT_ADMIN_ITEMS.has(item.key)) };
        }
        return s;
      });
  }

  return (
    <nav
      aria-label={t('admin.sidebar.navLabel', 'Admin navigation')}
      className="flex flex-1 min-h-0 flex-col"
      data-testid="admin-panel"
    >
      {/* Named by its visible text, shortcut included (WCAG 2.5.3). */}
      <div className="px-3 pb-2 border-b border-line">
        <button
          type="button"
          onClick={() => window.dispatchEvent(new Event('admin:open-palette'))}
          className="flex items-center w-full gap-2 px-3 py-2 text-sm text-fg-muted bg-bg border border-line rounded-lg hover:bg-sunken-hover transition-colors"
        >
          <MagnifyingGlassIcon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span className="flex-1 text-left text-xs">
            {t('admin.sidebar.searchPlaceholder', 'Search admin... Cmd+K')}
          </span>
        </button>
      </div>
      <SidebarContent sections={sections} onNavigate={onNavigate} />
    </nav>
  );
}
