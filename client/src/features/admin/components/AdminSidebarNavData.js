// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  MegaphoneIcon,
  CalendarDaysIcon,
  QueueListIcon,
  HomeIcon,
  CpuChipIcon,
  SparklesIcon,
  LanguageIcon,
  Cog6ToothIcon,
  WindowIcon,
  DocumentTextIcon,
  FolderIcon,
  CodeBracketIcon,
  UsersIcon,
  UserGroupIcon,
  ScaleIcon,
  ShieldCheckIcon,
  KeyIcon,
  LinkIcon,
  ChartBarIcon,
  ClipboardDocumentListIcon,
  SignalIcon,
  FlagIcon,
  LockClosedIcon,
  ArrowDownTrayIcon,
  ArrowPathIcon,
  ArrowsRightLeftIcon,
  ExclamationTriangleIcon,
  ClipboardDocumentCheckIcon,
  NewspaperIcon,
  BookOpenIcon,
  MicrophoneIcon,
  StarIcon,
  ChatBubbleLeftRightIcon,
  ServerStackIcon,
  EyeIcon,
  CircleStackIcon,
  ShieldExclamationIcon
} from '@heroicons/react/24/outline';

/**
 * Returns the 8-section sidebar navigation structure.
 *
 * @param {object} params
 * @param {function} params.t - i18n translation function
 * @param {function} params.showAdminPage - (key: string) => boolean
 * @param {object} params.featureFlags - FeatureFlags instance
 * @param {object} [params.badges] - Counts shown next to items, by item key (`euAiActOff`: show "Off")
 *   (`integrations`: open integration requests and requests for internal websites)
 */
export function getAdminNavSections({ t, showAdminPage, featureFlags, badges = {} }) {
  const ff = featureFlags ? featureFlags.isEnabled.bind(featureFlags) : () => true;

  return [
    {
      id: 'overview',
      label: t('admin.sidebar.sections.overview', 'Overview'),
      icon: HomeIcon,
      items: [
        {
          key: 'home',
          label: t('admin.nav.overview', 'Overview'),
          href: '/admin',
          icon: HomeIcon,
          visible: showAdminPage('home')
        }
      ]
    },
    {
      id: 'whatsNew',
      label: t('admin.sidebar.sections.whatsNewAndDocs', "What's New & Docs"),
      icon: NewspaperIcon,
      items: [
        {
          key: 'changelog',
          label: t('admin.nav.changelog', "What's New"),
          href: '/admin/changelog',
          icon: NewspaperIcon,
          visible: true
        },
        {
          key: 'docs',
          label: t('admin.nav.docs', 'Documentation'),
          href: '/admin/docs',
          icon: BookOpenIcon,
          visible: true
        }
      ]
    },
    {
      id: 'aiWorkspace',
      label: t('admin.sidebar.sections.aiWorkspace', 'AI Workspace'),
      icon: CpuChipIcon,
      items: [
        {
          key: 'apps',
          label: t('admin.nav.apps', 'Apps'),
          href: '/admin/apps',
          icon: WindowIcon,
          visible: showAdminPage('apps')
        },
        {
          // Models and the providers serving them are one area with two tabs
          // (ModelsTabsHeader); the Providers tab keeps its own route and permission.
          key: 'models',
          label: t('admin.nav.models', 'Models'),
          // Only one of the two pages may be hidden: the entry opens the one that is left.
          href: showAdminPage('models') ? '/admin/models' : '/admin/providers',
          activeFor: [
            '/admin/providers',
            '/admin/models',
            '/admin/model-routing',
            '/admin/routing-reviews'
          ],
          icon: CpuChipIcon,
          visible: showAdminPage('models') || showAdminPage('providers')
        },
        {
          key: 'prompts',
          label: t('admin.nav.prompts', 'Prompts'),
          href: '/admin/prompts',
          icon: DocumentTextIcon,
          visible: showAdminPage('prompts')
        },
        {
          key: 'skills',
          label: t('admin.nav.skills', 'Skills'),
          href: '/admin/skills',
          icon: SparklesIcon,
          visible: showAdminPage('skills') && ff('skills', false)
        },
        {
          key: 'agents',
          label: t('admin.nav.agents', 'Agents'),
          href: '/admin/agents',
          icon: UserGroupIcon,
          visible: showAdminPage('agents') && ff('agents', false)
        },
        {
          key: 'projects',
          label: t('admin.nav.projects', 'Projects'),
          href: '/admin/projects',
          icon: FolderIcon,
          visible: showAdminPage('projects') && ff('projects', true)
        },
        {
          key: 'workflows',
          label: t('admin.nav.workflows', 'Workflows'),
          href: '/admin/workflows',
          icon: CodeBracketIcon,
          visible: showAdminPage('workflows') && ff('workflows', false)
        },
        {
          key: 'marketplace',
          label: t('admin.nav.marketplace', 'Marketplace'),
          href: '/admin/marketplace',
          icon: SparklesIcon,
          visible: ff('marketplace', false)
        },
        {
          key: 'switch-over',
          label: t('admin.nav.switchOver', 'Switch-over'),
          href: '/admin/switch-over',
          icon: ArrowsRightLeftIcon,
          visible: ff('switchOver', false)
        }
      ]
    },
    {
      id: 'accessIdentity',
      label: t('admin.sidebar.sections.accessIdentity', 'Access & Identity'),
      icon: ShieldCheckIcon,
      items: [
        {
          key: 'users',
          label: t('admin.nav.users', 'Users'),
          href: '/admin/users',
          icon: UsersIcon,
          visible: showAdminPage('users')
        },
        {
          key: 'groups',
          label: t('admin.nav.groups', 'Groups'),
          href: '/admin/groups',
          icon: UserGroupIcon,
          visible: showAdminPage('groups')
        },
        {
          key: 'governance',
          label: t('admin.nav.governance', 'Governance'),
          href: '/admin/governance',
          icon: EyeIcon,
          visible: showAdminPage('governance')
        },
        {
          key: 'auth',
          label: t('admin.nav.authentication', 'Authentication'),
          href: '/admin/auth',
          icon: ShieldCheckIcon,
          visible: showAdminPage('auth')
        },
        {
          key: 'oauth',
          label: t('admin.nav.oauth', 'OAuth'),
          href: '/admin/oauth',
          icon: KeyIcon,
          visible: true
        }
      ]
    },
    {
      id: 'integrations',
      label: t('admin.sidebar.sections.integrations', 'Integrations'),
      icon: LinkIcon,
      items: [
        {
          key: 'integrations',
          label: t('admin.nav.integrations', 'Integrations'),
          href: '/admin/integrations',
          icon: LinkIcon,
          visible: true,
          badge: badges.integrations || 0,
          badgeLabel: t(
            'admin.integrations.requests.sidebarBadge',
            '{{count}} open requests (integrations and websites)',
            { count: badges.integrations || 0 }
          )
        },
        {
          key: 'mcp-gateway',
          label: t('admin.nav.mcpGateway', 'MCP gateway'),
          href: '/admin/mcp/gateway',
          icon: LinkIcon,
          visible: true
        },
        {
          key: 'credentials',
          label: t('admin.nav.credentials', 'Credentials'),
          href: '/admin/credentials',
          icon: KeyIcon,
          visible: true
        }
      ]
    },
    {
      id: 'customization',
      label: t('admin.sidebar.sections.customization', 'Customization'),
      icon: SparklesIcon,
      items: [
        {
          key: 'ui',
          label: t('admin.nav.ui', 'UI Customization'),
          href: '/admin/ui',
          icon: SparklesIcon,
          visible: showAdminPage('ui')
        },
        {
          key: 'disclaimer',
          label: t('admin.nav.disclaimer', 'Disclaimer'),
          href: '/admin/disclaimer',
          icon: ExclamationTriangleIcon,
          visible: showAdminPage('ui')
        },
        {
          key: 'localization',
          label: t('admin.nav.localization', 'Localization'),
          href: '/admin/localization',
          icon: LanguageIcon,
          visible: showAdminPage('ui')
        },
        {
          key: 'pages',
          label: t('admin.nav.pages', 'Pages'),
          href: '/admin/pages',
          icon: DocumentTextIcon,
          visible: showAdminPage('pages')
        },
        {
          key: 'document-templates',
          label: t('admin.nav.documentTemplates', 'Document templates'),
          href: '/admin/document-templates',
          icon: DocumentTextIcon,
          visible: showAdminPage('ui')
        },
        {
          key: 'shortlinks',
          label: t('admin.nav.shortlinks', 'Short Links'),
          href: '/admin/shortlinks',
          icon: LinkIcon,
          visible: showAdminPage('shortlinks')
        }
      ]
    },
    {
      id: 'observability',
      label: t('admin.sidebar.sections.observability', 'Observability'),
      icon: SignalIcon,
      items: [
        {
          key: 'usage',
          label: t('admin.nav.usage', 'Usage Reports'),
          href: '/admin/usage',
          icon: ChartBarIcon,
          visible: showAdminPage('usage')
        },
        {
          key: 'feedback',
          label: t('admin.nav.feedback', 'Feedback'),
          href: '/admin/feedback',
          icon: StarIcon,
          visible: showAdminPage('feedback')
        },
        {
          key: 'logging',
          label: t('admin.nav.logging', 'Logging'),
          href: '/admin/logging',
          icon: ClipboardDocumentListIcon,
          visible: showAdminPage('logging')
        },
        {
          key: 'telemetry',
          label: t('admin.nav.telemetry', 'Telemetry'),
          href: '/admin/telemetry',
          icon: SignalIcon,
          visible: showAdminPage('telemetry')
        },
        {
          key: 'system-resources',
          label: t('admin.nav.systemResources', 'System Resources'),
          href: '/admin/system-resources',
          icon: ServerStackIcon,
          visible: showAdminPage('system')
        },
        {
          key: 'chat-history',
          label: t('admin.nav.chatHistory', 'Chat History'),
          href: '/admin/chat-history',
          icon: ChatBubbleLeftRightIcon,
          visible: showAdminPage('chatHistory')
        },
        {
          key: 'scheduled-tasks',
          label: t('admin.nav.scheduledTasks', 'Scheduled Tasks'),
          href: '/admin/scheduled-tasks',
          icon: CalendarDaysIcon,
          visible: ff('scheduledTasks', false)
        },
        {
          key: 'runs',
          label: t('admin.nav.runs', 'Runs'),
          href: '/admin/runs',
          icon: QueueListIcon,
          visible: true
        },
        {
          key: 'audit-log',
          label: t('admin.nav.auditLog', 'Audit Log'),
          href: '/admin/audit-log',
          icon: ClipboardDocumentCheckIcon,
          visible: true
        }
      ]
    },
    {
      id: 'platform',
      label: t('admin.sidebar.sections.platform', 'Platform'),
      icon: Cog6ToothIcon,
      items: [
        {
          key: 'features',
          label: t('admin.nav.features', 'Features'),
          href: '/admin/features',
          icon: FlagIcon,
          visible: showAdminPage('features')
        },
        {
          key: 'announcements',
          label: t('admin.nav.announcements', 'Announcements'),
          href: '/admin/announcements',
          icon: MegaphoneIcon,
          visible: showAdminPage('announcements') && ff('notifications', false)
        },
        {
          key: 'opensearch',
          label: t('admin.nav.opensearch', 'OpenSearch'),
          href: '/admin/opensearch',
          icon: CircleStackIcon,
          visible: showAdminPage('system')
        },
        {
          key: 'voice-input',
          label: t('admin.nav.voiceInput', 'Voice Input'),
          href: '/admin/voice-input',
          icon: MicrophoneIcon,
          visible: showAdminPage('system')
        },
        {
          key: 'artifacts',
          label: t('admin.nav.artifacts', 'Artifacts'),
          href: '/admin/artifacts',
          icon: DocumentTextIcon,
          visible: showAdminPage('system')
        },
        {
          key: 'limits',
          label: t('admin.nav.limits', 'Limits & retention'),
          href: '/admin/limits',
          icon: ScaleIcon,
          visible: showAdminPage('system')
        },
        {
          key: 'guardrails',
          label: t('admin.nav.guardrails', 'Guardrails'),
          href: '/admin/guardrails',
          icon: ShieldExclamationIcon,
          visible: showAdminPage('system')
        },
        {
          key: 'security',
          label: t('admin.nav.security', 'Security'),
          href: '/admin/security',
          icon: LockClosedIcon,
          visible: showAdminPage('system')
        },
        {
          key: 'eu-ai-act',
          label: t('admin.nav.euAiAct', 'EU AI Act'),
          href: '/admin/eu-ai-act',
          icon: ScaleIcon,
          // Only while the EU AI Act master switch is off: visible from every admin page.
          badgeText: badges.euAiActOff ? t('admin.euAiAct.master.navOff', 'Off') : undefined,
          badgeLabel: badges.euAiActOff
            ? t('admin.euAiAct.master.offTitle', 'EU AI Act features are switched off')
            : undefined,
          visible: showAdminPage('system')
        },
        {
          key: 'backup',
          label: t('admin.nav.backup', 'Backup & Restore'),
          href: '/admin/backup',
          icon: ArrowDownTrayIcon,
          visible: showAdminPage('system')
        },
        {
          key: 'updates',
          label: t('admin.nav.updates', 'Updates'),
          href: '/admin/updates',
          icon: ArrowPathIcon,
          visible: showAdminPage('system')
        },
        {
          key: 'advanced',
          label: t('admin.nav.advanced', 'Advanced'),
          href: '/admin/advanced',
          icon: ExclamationTriangleIcon,
          visible: showAdminPage('system')
        }
      ]
    }
  ].map(section => ({
    ...section,
    items: section.items
      .filter(item => item.visible)
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }))
  }));
}

/** Sections a content admin (contentAdmin, no adminAccess) sees */
const CONTENT_ADMIN_SECTIONS = new Set(['overview', 'aiWorkspace']);
/** Items of the AI workspace a content admin sees: the content they manage */
const CONTENT_ADMIN_ITEMS = new Set([
  'apps',
  'prompts',
  'skills',
  'projects',
  'workflows',
  'marketplace',
  'switch-over'
]);

/**
 * The sidebar of a content admin: the overview and the content pages of the AI
 * workspace (apps, prompts, skills, projects, workflows, marketplace, switch-over). Models
 * and every other section stay with full admins; the server refuses them too.
 *
 * @param {Array<object>} sections - The sections of {@link getAdminNavSections}
 * @returns {Array<object>} The sections a content admin sees
 */
export function contentAdminNavSections(sections) {
  return sections
    .filter(s => CONTENT_ADMIN_SECTIONS.has(s.id))
    .map(s =>
      s.id === 'aiWorkspace'
        ? { ...s, items: s.items.filter(item => CONTENT_ADMIN_ITEMS.has(item.key)) }
        : s
    );
}

/**
 * The sidebar of a reviewer of approval requests (#4515): the requests and
 * nothing else, under the AI workspace. A content admin who also reviews gets
 * the entry next to their content pages.
 *
 * @param {Array<object>} sections - The sections the person sees otherwise ([] for a reviewer only)
 * @param {Function} t - i18next t
 * @returns {Array<object>}
 */
export function withRoutingReviewsNav(sections, t) {
  const item = {
    key: 'routingReviews',
    label: t('admin.models.tabs.reviews', 'Approval requests'),
    href: '/admin/routing-reviews',
    activeFor: ['/admin/routing-reviews'],
    icon: ClipboardDocumentCheckIcon,
    visible: true
  };
  const workspace = sections.find(section => section.id === 'aiWorkspace');
  if (workspace) {
    return sections.map(section =>
      section === workspace ? { ...section, items: [...section.items, item] } : section
    );
  }
  return [
    ...sections,
    {
      id: 'aiWorkspace',
      label: t('admin.sidebar.sections.aiWorkspace', 'AI Workspace'),
      icon: CpuChipIcon,
      items: [item]
    }
  ];
}

/**
 * The sidebar of a member of Governance without full admin rights: the Governance page in its
 * usual section, after what the person sees otherwise. Nothing when the page is switched off.
 *
 * @param {Array<object>} sections - The sections the person sees otherwise
 * @param {Array<object>} all - The sections of {@link getAdminNavSections}
 * @returns {Array<object>}
 */
export function withGovernanceNav(sections, all) {
  const own = all
    .map(section => ({
      ...section,
      items: section.items.filter(item => item.key === 'governance')
    }))
    .filter(section => section.items.length > 0);
  return [...sections, ...own];
}
