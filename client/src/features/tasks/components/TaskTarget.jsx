// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { SelectPickerField } from '../../../shared/components/PickerFields';
import { NEW_AGENT_PATH } from '../../agents/utils/agentRoutes';
import useSchedulableAgents from '../hooks/useSchedulableAgents';

/**
 * What a new scheduled task runs: an app or an agent. Shown only to people who
 * may use agents; a saved task keeps its kind.
 *
 * @param {Object} props
 * @param {'app'|'agent'} props.value
 * @param {(value: 'app'|'agent') => void} props.onChange
 */
export function TaskTargetChoice({ value, onChange }) {
  const { t } = useTranslation();
  return (
    <fieldset data-testid="task-target">
      <legend className="mb-1 block text-sm font-medium text-fg">
        {t('scheduledTasks.target.legend')}
      </legend>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {['app', 'agent'].map(kind => (
          <label
            key={kind}
            className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 focus-within:ring-2 focus-within:ring-focus ${
              value === kind
                ? 'border-primary bg-primary-subtle'
                : 'border-line-control bg-control hover:bg-control-hover'
            }`}
          >
            <input
              type="radio"
              name="task-target"
              value={kind}
              checked={value === kind}
              onChange={() => onChange(kind)}
              aria-labelledby={`task-target-${kind}`}
              aria-describedby={`task-target-${kind}-hint`}
              className="mt-0.5 h-4 w-4 border-line-control text-primary-fg focus:ring-focus"
            />
            <span>
              <span id={`task-target-${kind}`} className="block text-sm font-medium text-fg">
                {t(`scheduledTasks.target.${kind}`)}
              </span>
              <span
                id={`task-target-${kind}-hint`}
                className="mt-0.5 block text-xs text-fg-tertiary"
              >
                {t(`scheduledTasks.target.${kind}Hint`)}
              </span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * The agent a scheduled task runs: one of the viewer's, one shared with them or
 * provided for them, and for an administrator the ones with their own identity.
 *
 * @param {Object} props
 * @param {string} props.value - The chosen agent's id, or ''.
 * @param {(agentId: string) => void} props.onChange
 * @param {string} [props.error]
 */
export function TaskAgentPicker({ value, onChange, error }) {
  const { t } = useTranslation();
  const { agents, loading, failed, retry } = useSchedulableAgents();
  const options = useMemo(
    () =>
      agents.map(agent => ({
        id: agent.id,
        label: agent.name,
        detail: agent.ownIdentity
          ? t('scheduledTasks.agent.ownIdentity')
          : agent.access === 'use'
            ? t('scheduledTasks.agent.sharedBy', { owner: agent.owner?.name || '' })
            : agent.description || undefined
      })),
    [agents, t]
  );
  if (loading) return <p className="text-sm text-fg-tertiary">{t('common.loading')}</p>;
  if (failed) {
    return (
      <p className="flex flex-wrap items-center gap-3 text-sm text-danger">
        {t('scheduledTasks.agent.loadFailed')}
        <button
          type="button"
          onClick={retry}
          className="rounded-lg border border-line-control px-3 py-1.5 text-sm font-medium text-fg hover:bg-control-hover"
        >
          {t('common.retry')}
        </button>
      </p>
    );
  }
  if (options.length === 0 && !value) {
    return (
      <div className="text-sm text-fg-secondary" data-testid="task-no-agents">
        <p>{t('scheduledTasks.agent.noAgents')}</p>
        <Link to={NEW_AGENT_PATH} className="text-primary-fg hover:underline">
          {t('scheduledTasks.agent.createAgent')}
        </Link>
      </div>
    );
  }
  // The saved agent is gone, or can no longer be scheduled.
  const lost = Boolean(value) && !options.some(option => option.id === value);
  return (
    <div>
      <SelectPickerField
        id="task-agent"
        label={t('scheduledTasks.agent.label')}
        options={options}
        value={value}
        onChange={onChange}
        placeholder={lost ? t('scheduledTasks.agent.unknown') : t('scheduledTasks.agent.choose')}
        error={error}
        testId="task-agent-picker"
      />
      <p className="mt-1 text-xs text-fg-tertiary">
        {lost ? t('scheduledTasks.agent.lostHint') : t('scheduledTasks.agent.pickerHint')}
      </p>
    </div>
  );
}
