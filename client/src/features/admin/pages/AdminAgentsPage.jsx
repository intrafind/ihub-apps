// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useRef } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import Tabs from '../../../shared/components/Tabs';
import { useAuth } from '../../../shared/contexts/AuthContext';
import AgentsActivityPanel from '../components/agents/AgentsActivityPanel';
import AgentsOverviewPanel from '../components/agents/AgentsOverviewPanel';
import ProvidedAgentsPanel from '../components/agents/ProvidedAgentsPanel';
import { useFilterParams } from '../hooks/useFilterState';
import { isFullAdmin } from '../utils/adminAccess';
import { NEW_PROVIDED_AGENT_PATH } from '../../agents/utils/agentRoutes';

const TABS = ['overview', 'activity', 'provided'];

/** The line under the heading, by tab. */
const SUBTITLES = {
  overview: 'admin.agents.overview.subtitle',
  activity: 'admin.agents.activity.subtitle',
  provided: 'admin.agents.subtitle'
};

/**
 * Admin → Agents (`/admin/agents`): every agent of the installation for an
 * administrator, what they did in a period, and the provided agents. Somebody who only provides agents
 * sees the second part, without tabs.
 */
export default function AdminAgentsPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const headingRef = useRef(null);
  const { get, setMany } = useFilterParams();
  const admin = isFullAdmin(user);
  const tab = !admin ? 'provided' : TABS.includes(get('tab')) ? get('tab') : TABS[0];

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      <div className="mb-6 sm:flex sm:items-start sm:gap-4">
        <div className="sm:flex-auto">
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="text-2xl font-semibold text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus rounded-sm"
          >
            {t('admin.agents.title')}
          </h1>
          <p className="mt-2 max-w-3xl text-sm text-fg-secondary">{t(SUBTITLES[tab])}</p>
        </div>
        <div className="mt-4 sm:mt-0 sm:flex-none">
          <Link
            to={NEW_PROVIDED_AGENT_PATH}
            className="inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium text-on-primary bg-primary hover:bg-primary-hover"
          >
            <Icon name="plus" size="sm" />
            {t('admin.agents.new')}
          </Link>
        </div>
      </div>
      {admin ? (
        <>
          <Tabs
            tabs={TABS.map(id => ({ id, label: t(`admin.agents.tabs.${id}`) }))}
            activeId={tab}
            // Each tab has filters of its own.
            onChange={id =>
              setMany({
                tab: id === TABS[0] ? null : id,
                q: null,
                kind: null,
                filter: null,
                range: null,
                from: null,
                to: null,
                auto: null
              })
            }
            ariaLabel={t('admin.agents.tabs.label')}
          />
          <div role="tabpanel" id={`tabpanel-${tab}`} aria-labelledby={`tab-${tab}`}>
            {tab === 'overview' && <AgentsOverviewPanel />}
            {tab === 'activity' && <AgentsActivityPanel />}
            {tab === 'provided' && <ProvidedAgentsPanel headingRef={headingRef} />}
          </div>
        </>
      ) : (
        <ProvidedAgentsPanel headingRef={headingRef} />
      )}
    </div>
  );
}
