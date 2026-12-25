// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import AdminEmptyState from '../components/AdminEmptyState';
import AdminLoadError from '../components/AdminLoadError';
import { useConfirmAction } from '../hooks/useConfirmAction';
import {
  deleteProvidedAgent,
  fetchProvidedAgent,
  fetchProvidedAgents,
  resumeAgent
} from '../../../api';
import { useAuth } from '../../../shared/contexts/AuthContext';
import Badge from '../../../shared/components/Badge';
import PauseAgentDialog from '../components/PauseAgentDialog';
import { isFullAdmin } from '../utils/adminAccess';
import { errorMessage, formatDateTime } from '../../tasks/utils/taskFormat';
import {
  NEW_PROVIDED_AGENT_PATH,
  agentChangesPath,
  providedAgentEditPath
} from '../../agents/utils/agentRoutes';

const PRIMARY_BUTTON =
  'inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium text-on-primary bg-primary hover:bg-primary-hover';

/**
 * Admin → Agents (`/admin/agents`): the provided agents, which run as the
 * person who uses them, for the groups they are given to. Each row names its
 * groups and what people may change; a delete first says what it touches.
 */
export default function AdminAgentsPage() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const [pausing, setPausing] = useState(null);
  const [agents, setAgents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const headingRef = useRef(null);
  const { requestConfirm, dialogProps } = useConfirmAction();

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setAgents((await fetchProvidedAgents()) || []);
    } catch (err) {
      setError(errorMessage(err, t('admin.agents.loadError')));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  async function confirmDelete(agent) {
    let counts = null;
    try {
      counts = (await fetchProvidedAgent(agent.id)).counts || null;
    } catch {
      counts = null;
    }
    const consequences = [t('admin.agents.delete.memory'), t('admin.agents.delete.changes')];
    if (counts?.people) consequences.push(t('admin.agents.delete.chats', { count: counts.people }));
    if (counts?.tasks) consequences.push(t('admin.agents.delete.tasks', { count: counts.tasks }));
    requestConfirm({
      title: t('admin.agents.delete.title', { name: agent.name }),
      message: t('admin.agents.delete.text'),
      consequences,
      irreversible: true,
      confirmLabel: t('admin.agents.delete.confirm'),
      danger: true,
      focusAfterSuccess: headingRef,
      action: async () => {
        await deleteProvidedAgent(agent.id);
        setAgents(prev => prev.filter(entry => entry.id !== agent.id));
      }
    });
  }

  function confirmResume(agent) {
    requestConfirm({
      title: t('admin.agents.resume.title', { name: agent.name }),
      message: t('admin.agents.resume.text'),
      confirmLabel: t('admin.agents.resume.confirm'),
      action: async () => {
        await resumeAgent(agent.id);
        setAgents(prev =>
          prev.map(entry => (entry.id === agent.id ? { ...entry, paused: null } : entry))
        );
      }
    });
  }

  if (error && agents.length === 0 && !loading) {
    return <AdminLoadError title={t('admin.agents.loadError')} message={error} framed={false} />;
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      <div className="sm:flex sm:items-start sm:gap-4">
        <div className="sm:flex-auto">
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="text-2xl font-semibold text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus rounded-sm"
          >
            {t('admin.agents.title')}
          </h1>
          <p className="mt-2 text-sm text-fg-secondary">{t('admin.agents.subtitle')}</p>
        </div>
        <div className="mt-4 sm:mt-0 sm:flex-none">
          <Link to={NEW_PROVIDED_AGENT_PATH} className={PRIMARY_BUTTON}>
            <Icon name="plus" size="sm" />
            {t('admin.agents.new')}
          </Link>
        </div>
      </div>

      {loading ? (
        <p className="mt-8 text-sm text-fg-muted">{t('admin.agents.loading')}</p>
      ) : agents.length === 0 ? (
        <div className="mt-8">
          <AdminEmptyState
            icon="user"
            title={t('admin.agents.emptyTitle')}
            description={t('admin.agents.emptyText')}
            action={
              <Link to={NEW_PROVIDED_AGENT_PATH} className={PRIMARY_BUTTON}>
                {t('admin.agents.new')}
              </Link>
            }
          />
        </div>
      ) : (
        <ul className="mt-8 divide-y divide-line rounded-lg border border-line bg-surface">
          {agents.map(agent => (
            <li
              key={agent.id}
              className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center"
              data-testid="provided-agent-row"
            >
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 font-medium text-fg">
                  {agent.name}
                  {agent.paused && <Badge tone="warning">{t('admin.agents.paused')}</Badge>}
                </p>
                {agent.description && (
                  <p className="mt-0.5 text-sm text-fg-secondary">{agent.description}</p>
                )}
                <p className="mt-1 text-sm text-fg-tertiary">
                  {agent.access?.groups?.length
                    ? t('admin.agents.groups', {
                        groups: agent.access.groups.map(group => group.name).join(', ')
                      })
                    : t('admin.agents.noGroups')}
                </p>
                <p className="text-sm text-fg-tertiary">
                  {agent.userSettableFields?.length
                    ? t('admin.agents.openFields', {
                        fields: agent.userSettableFields
                          .map(field => t(`admin.agentEditor.open.${field}`))
                          .join(', ')
                      })
                    : t('admin.agents.noOpenFields')}
                </p>
                {agent.paused && (
                  <p className="mt-1 text-sm text-fg" data-testid="agent-pause-reason">
                    {t(agent.paused.pausedBy ? 'admin.agents.pausedBy' : 'admin.agents.pausedOn', {
                      name: agent.paused.pausedBy,
                      when: formatDateTime(agent.paused.pausedAt, i18n.language),
                      reason: agent.paused.reason
                    })}
                  </p>
                )}
                {agent.runsAs === 'agent' && (
                  <p className="text-sm text-fg-tertiary" data-testid="provided-agent-own-identity">
                    {t('admin.agents.ownIdentity', {
                      count:
                        (agent.chatAccess?.users?.length || 0) +
                        (agent.chatAccess?.groups?.length || 0)
                    })}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {isFullAdmin(user) && (
                  <Link
                    to={agentChangesPath(agent.id)}
                    aria-label={t('admin.agentChanges.openNamed', { name: agent.name })}
                    className="inline-flex items-center rounded-lg border border-button-secondary-border bg-button-secondary px-3 py-1.5 text-sm font-medium text-button-secondary-fg hover:bg-button-secondary-hover"
                  >
                    {t('admin.agentChanges.open')}
                  </Link>
                )}
                <Link
                  to={providedAgentEditPath(agent.id)}
                  aria-label={t('admin.agents.editNamed', { name: agent.name })}
                  className="inline-flex items-center rounded-lg border border-button-secondary-border bg-button-secondary px-3 py-1.5 text-sm font-medium text-button-secondary-fg hover:bg-button-secondary-hover"
                >
                  {t('admin.agents.edit')}
                </Link>
                <button
                  type="button"
                  onClick={() => (agent.paused ? confirmResume(agent) : setPausing(agent))}
                  aria-label={t(
                    agent.paused ? 'admin.agents.resume.named' : 'admin.agents.pause.named',
                    { name: agent.name }
                  )}
                  className="inline-flex items-center rounded-lg border border-button-secondary-border bg-button-secondary px-3 py-1.5 text-sm font-medium text-button-secondary-fg hover:bg-button-secondary-hover"
                >
                  {t(agent.paused ? 'admin.agents.resume.action' : 'admin.agents.pause.action')}
                </button>
                <button
                  type="button"
                  onClick={() => confirmDelete(agent)}
                  aria-label={t('admin.agents.deleteNamed', { name: agent.name })}
                  className="inline-flex items-center rounded-lg px-3 py-1.5 text-sm font-medium text-danger hover:bg-control-hover"
                >
                  {t('admin.agents.deleteAction')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {pausing && (
        <PauseAgentDialog
          agent={pausing}
          canStopRuns={isFullAdmin(user)}
          onClose={() => setPausing(null)}
          onPaused={() => {
            setPausing(null);
            void load();
          }}
        />
      )}
      <ConfirmDialog {...dialogProps} />
    </div>
  );
}
