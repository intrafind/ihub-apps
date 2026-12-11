// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import { useUIConfig } from '../../contexts/UIConfigContext';
import useFeatureFlags from '../../hooks/useFeatureFlags';
import { useChatPersistence } from '../../hooks/useChats';
import { canAccessLink, FEATURE_ROUTES } from '../../../utils/pageAccess';
import {
  useCanCreateScheduledTasks,
  useScheduledTaskNotifications,
  useScheduledTasksAvailable
} from '../../../features/tasks/hooks/useScheduledTasks';
import { useProjectsAvailability } from '../../../features/projects/hooks/useProjects';
import { chatRailTarget, isExternalLink } from './areas';

/**
 * The configured header links (`ui.json` `header.links`) this viewer may see:
 * the entries already represented by a rail item (`/`, `/apps`) are left out,
 * and feature gates and page access apply.
 *
 * @returns {{ external: Array<Object>, internal: Array<Object> }} The family
 *   links of the rail, and the internal links of the Chat panel.
 */
export function useConfiguredLinks() {
  const { uiConfig } = useUIConfig();
  const { user, isAuthenticated } = useAuth();
  const featureFlags = useFeatureFlags();
  const promptsEnabled =
    uiConfig?.promptsList?.enabled !== false && featureFlags.isEnabled('promptsLibrary', true);

  return useMemo(() => {
    const links = Array.isArray(uiConfig?.header?.links) ? uiConfig.header.links : [];
    const visible = links.filter(link => {
      if (!link?.url) return false;
      if (link.url === '/' || link.url === '/apps') return false;
      if (link.url.startsWith('/prompts') && !promptsEnabled) return false;
      const featureId = FEATURE_ROUTES[link.url];
      if (featureId && !featureFlags.isEnabled(featureId, true)) return false;
      return canAccessLink(link, { uiConfig, isAuthenticated, user });
    });
    return {
      external: visible.filter(link => isExternalLink(link.url)),
      internal: visible.filter(link => !isExternalLink(link.url))
    };
  }, [uiConfig, featureFlags, promptsEnabled, isAuthenticated, user]);
}

/**
 * The items of the family rail for the current area, with their gates.
 *
 * @param {string} area - The current area (`areaForPath`).
 * @param {{ lastChatRoute?: string|null }} [options] - The last chat-area route of this tab.
 * @returns {{
 *   primary: Array<{id: string, icon: string, label: string, to: string, active: boolean, badge?: string}>,
 *   family: Array<{id: string, icon: string, name: Object|string, to: string, external: true}>,
 *   bottom: Array<Object>,
 *   showLanguage: boolean
 * }}
 */
export default function useRailItems(area, { lastChatRoute = null } = {}) {
  const { t } = useTranslation();
  const { uiConfig } = useUIConfig();
  const { user } = useAuth();
  const featureFlags = useFeatureFlags();
  const chatsEnabled = useChatPersistence();
  const tasksAvailable = useScheduledTasksAvailable();
  const canCreateTasks = useCanCreateScheduledTasks();
  const tasksEnabled = tasksAvailable && canCreateTasks;
  const { count: unseenTaskRuns } = useScheduledTaskNotifications();
  const { userProjectsEnabled: projectsEnabled } = useProjectsAvailability();
  const { external } = useConfiguredLinks();

  // Same gate as the /prompts route in App.jsx.
  const promptsEnabled =
    uiConfig?.promptsList?.enabled !== false && featureFlags.isEnabled('promptsLibrary', true);
  // Content admins manage apps, prompts and projects in the admin (#1923).
  const isFullAdmin = user?.isAdmin === true;
  const canAccessAdmin = isFullAdmin || user?.permissions?.contentAdmin === true;
  const unseenLabel =
    unseenTaskRuns > 0
      ? t('sidebar.unseenBadge', '{{count}} new', { count: unseenTaskRuns })
      : null;

  // The last chat route of this tab, kept in state by the shell.
  const chatTarget = chatRailTarget({ chatsEnabled, lastRoute: lastChatRoute });

  const primary = [
    { id: 'home', icon: 'home', label: t('shell.rail.home', 'Home'), to: '/' },
    {
      id: 'chat',
      icon: 'chat-bubble-left-right',
      label: t('shell.rail.chat', 'Chat'),
      to: chatTarget
    },
    projectsEnabled && {
      id: 'projects',
      icon: 'folder',
      label: t('sidebar.projects', 'Projects'),
      to: '/projects'
    },
    tasksEnabled && {
      id: 'tasks',
      icon: 'calendar',
      label: t('sidebar.tasks', 'Scheduled tasks'),
      to: '/tasks'
    },
    promptsEnabled && {
      id: 'library',
      icon: 'book-open',
      label: t('sidebar.library', 'Library'),
      to: '/prompts'
    }
  ]
    .filter(Boolean)
    .map(item => ({ ...item, active: item.id === area }));

  const family = external.map(link => ({
    id: `link:${link.url}`,
    icon: link.icon || (link.url.startsWith('mailto:') ? 'mail' : 'globe'),
    name: link.name,
    to: link.url,
    external: true,
    active: false
  }));

  const bottom = [
    canAccessAdmin && {
      id: 'admin',
      icon: 'cog',
      label: t('shell.rail.admin', 'Administration'),
      to: '/admin',
      active: area === 'admin'
    },
    // The documentation lives in the admin (Admin → Documentation), which is open to full
    // admins only (adminAuth): a content admin would get a 403, so Help is offered to full admins.
    isFullAdmin && {
      id: 'help',
      icon: 'question-mark-circle',
      label: t('shell.rail.help', 'Help'),
      to: '/admin/docs',
      active: false
    },
    tasksEnabled && {
      id: 'notifications',
      icon: 'bell',
      label: t('shell.rail.notifications', 'Notifications'),
      to: '/tasks',
      badge: unseenLabel,
      active: false
    }
  ].filter(Boolean);

  return {
    primary,
    family,
    bottom,
    showLanguage: uiConfig?.header?.languageSelector?.enabled !== false
  };
}
