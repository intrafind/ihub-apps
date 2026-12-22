// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import Icon from '../../../shared/components/Icon';
import Modal from '../../../shared/components/Modal';
import { fetchAgents, fetchProvidedAgents, updateScheduledTask } from '../../../api';
import { useAuth } from '../../../shared/contexts/AuthContext';
import { agentPath } from '../../agents/utils/agentRoutes';
import { errorMessage } from '../utils/taskFormat';

const button =
  'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium border border-line-control text-fg hover:bg-control-hover';

/**
 * The agent a scheduled task runs as (feature `agents`): none, or the agent's
 * name with a link. "Run as an agent" picks one of the viewer's agents or one
 * shared with them; "Detach" asks first and the task uses its app again.
 *
 * @param {Object} props
 * @param {Object} props.task - The task as the API returns it.
 * @param {boolean} [props.readOnly] - An administrator set the task up.
 * @param {boolean} [props.canAttach] - Agents are on and the person may use them. Detach stays
 *   offered without it: a task whose agent can no longer run needs a way back to its app.
 * @param {(task: Object) => void} props.onChanged - Gets the saved task.
 * @param {string} props.appName - The app the task uses when it runs without an agent.
 */
export default function TaskAgentField({
  task,
  readOnly = false,
  canAttach = true,
  onChanged,
  appName
}) {
  const { t } = useTranslation();
  const baseId = useId();
  const [agents, setAgents] = useState(null);
  const [picking, setPicking] = useState(false);
  const [choice, setChoice] = useState('');
  const [confirmDetach, setConfirmDetach] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const announce = useAnnounce();

  // An error is said through the page's one live region.
  useEffect(() => {
    if (error) announce(error);
  }, [error, announce]);
  useEffect(() => {
    if (picking && loadFailed) announce(t('scheduledTasks.agent.loadFailed'));
  }, [picking, loadFailed, announce, t]);

  const { user } = useAuth();
  // An admin may also let the task run as a provided agent with its own identity.
  const isAdmin = user?.isAdmin === true || user?.permissions?.adminAccess === true;

  // A failed load is not an empty list: the picker says so and loads again
  // when it is opened again.
  const [loadAttempt, setLoadAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const ownIdentity = isAdmin
      ? fetchProvidedAgents()
          .then(list => (list || []).filter(agent => agent.runsAs === 'agent'))
          .catch(() => [])
      : Promise.resolve([]);
    Promise.all([fetchAgents().then(result => result.items), ownIdentity])
      .then(([mine, ofIdentity]) => {
        if (cancelled) return;
        const identityIds = new Set(ofIdentity.map(agent => agent.id));
        setAgents([
          ...mine.filter(agent => !identityIds.has(agent.id)),
          ...ofIdentity.map(agent => ({ ...agent, ownIdentity: true }))
        ]);
        setLoadFailed(false);
      })
      .catch(() => {
        if (cancelled) return;
        setAgents([]);
        setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [isAdmin, loadAttempt]);

  // A fixed agent's run is its workflow, which a scheduled run does not start.
  const usable = (agents || []).filter(agent => !agent.suspended && agent.mode !== 'fixed');
  const current = (agents || []).find(agent => agent.id === task.agentId);

  // The picker always has a usable agent chosen, also when the list arrives
  // after it opened (a load done again after a failure).
  const selected = usable.some(agent => agent.id === choice) ? choice : usable[0]?.id || '';

  async function save(agentId) {
    setBusy(true);
    setError(null);
    try {
      const saved = await updateScheduledTask(task.id, { agentId });
      setPicking(false);
      setConfirmDetach(false);
      onChanged(saved);
    } catch (err) {
      setError(errorMessage(err, t('scheduledTasks.agent.saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div data-testid="task-agent">
      {task.agentId ? (
        <p className="text-fg">
          {current ? (
            <Link to={agentPath(task.agentId)} className="text-primary-fg hover:underline">
              {current.name}
            </Link>
          ) : (
            t('scheduledTasks.agent.unknown')
          )}
        </p>
      ) : (
        <p className="text-fg">{t('scheduledTasks.agent.none')}</p>
      )}
      <p className="mt-0.5 text-xs text-fg-tertiary">
        {task.agentId
          ? t('scheduledTasks.agent.attachedHint')
          : t('scheduledTasks.agent.noneHint', { app: appName })}
      </p>
      {!readOnly && (task.agentId || canAttach) && (
        <div className="mt-2 flex flex-wrap gap-2">
          {task.agentId ? (
            <button type="button" className={button} onClick={() => setConfirmDetach(true)}>
              <Icon name="x" size="sm" />
              {t('scheduledTasks.agent.detach')}
            </button>
          ) : (
            <button
              type="button"
              className={button}
              disabled={agents === null}
              onClick={() => {
                setChoice(usable[0]?.id || '');
                setError(null);
                if (loadFailed) setLoadAttempt(n => n + 1);
                setPicking(true);
              }}
            >
              <Icon name="cpu-chip" size="sm" />
              {t('scheduledTasks.agent.attach')}
            </button>
          )}
        </div>
      )}
      {error && !picking && !confirmDetach && <p className="mt-2 text-sm text-danger">{error}</p>}

      <Modal isOpen={picking} onClose={() => setPicking(false)} labelledBy={`${baseId}-title`}>
        <form
          className="p-6 space-y-4"
          onSubmit={event => {
            event.preventDefault();
            if (selected) void save(selected);
          }}
        >
          <h2 id={`${baseId}-title`} className="text-lg font-semibold text-fg">
            {t('scheduledTasks.agent.attachTitle')}
          </h2>
          <p className="text-sm text-fg-secondary">{t('scheduledTasks.agent.attachText')}</p>
          {usable.length > 0 ? (
            <div>
              <label htmlFor={`${baseId}-agent`} className="block text-sm font-medium text-fg">
                {t('scheduledTasks.agent.label')}
              </label>
              <select
                id={`${baseId}-agent`}
                value={selected}
                onChange={event => setChoice(event.target.value)}
                className="mt-1 w-full rounded-lg border border-line-control bg-control text-fg px-3 py-2 text-sm"
              >
                {usable.map(agent => (
                  <option key={agent.id} value={agent.id}>
                    {agent.ownIdentity
                      ? t('scheduledTasks.agent.ownIdentityOption', { name: agent.name })
                      : agent.access === 'use'
                        ? t('scheduledTasks.agent.sharedOption', {
                            name: agent.name,
                            owner: agent.owner?.name || ''
                          })
                        : agent.name}
                  </option>
                ))}
              </select>
            </div>
          ) : loadFailed ? (
            <p className="text-sm text-danger">{t('scheduledTasks.agent.loadFailed')}</p>
          ) : (
            <p className="text-sm text-fg-secondary">{t('scheduledTasks.agent.noAgents')}</p>
          )}
          {error && <p className="text-sm text-danger">{error}</p>}
          <div className="flex justify-end gap-3">
            <button type="button" className={button} onClick={() => setPicking(false)}>
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={busy || !selected}
              className="px-3 py-2 rounded-lg text-sm font-medium text-on-primary bg-primary hover:bg-primary-hover disabled:opacity-50"
            >
              {t('scheduledTasks.agent.attachConfirm')}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={confirmDetach}
        onClose={() => setConfirmDetach(false)}
        labelledBy={`${baseId}-detach-title`}
      >
        <div className="p-6 space-y-4">
          <h2 id={`${baseId}-detach-title`} className="text-lg font-semibold text-fg">
            {t('scheduledTasks.agent.detachTitle')}
          </h2>
          <p className="text-sm text-fg-secondary">
            {t('scheduledTasks.agent.detachText', { app: appName })}
          </p>
          {error && <p className="text-sm text-danger">{error}</p>}
          <div className="flex justify-end gap-3">
            <button type="button" className={button} onClick={() => setConfirmDetach(false)}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => save(null)}
              className="px-3 py-2 rounded-lg text-sm font-medium text-on-primary bg-primary hover:bg-primary-hover disabled:opacity-50"
            >
              {t('scheduledTasks.agent.detachConfirm')}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
