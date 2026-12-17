// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { useCanCreateScheduledTasks, useScheduledTasksAvailable } from '../hooks/useScheduledTasks';
import { NEW_SCHEDULED_TASK_PATH } from '../routes';

function ScheduleThisButton({ content, appId, enabledTools, integrationScopes, websearchEnabled }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <button
      type="button"
      onClick={() =>
        navigate(NEW_SCHEDULED_TASK_PATH, {
          state: {
            draft: {
              name: String(content || '')
                .trim()
                .split('\n')[0]
                .slice(0, 80),
              instructions: content,
              ...(appId ? { appId } : {}),
              ...(Array.isArray(enabledTools) ? { enabledTools } : {}),
              // The chat's web search switch, when the app offers web search.
              ...(typeof websearchEnabled === 'boolean' ? { websearchEnabled } : {}),
              // Where the chat searches now: the task keeps it (#3057).
              ...(integrationScopes && Object.keys(integrationScopes).length > 0
                ? { integrationScopes }
                : {})
            }
          }
        })
      }
      className="flex items-center gap-1 hover:text-indigo-600 transition-colors duration-150"
      title={t('scheduledTasks.scheduleThis', 'Schedule this…')}
      aria-label={t('scheduledTasks.scheduleThis', 'Schedule this…')}
    >
      <Icon name="calendar" size="sm" />
    </button>
  );
}

/**
 * "Schedule this…" on a sent message: opens the task form pre-filled with
 * the message, the current app, its tools, its web search switch and the
 * chat's integration scopes
 * (the iFinder search profile, the iAssistant), which the task keeps however
 * the chat changes later. Renders nothing (and touches no router) unless
 * scheduled tasks are available to the viewer.
 */
export default function ScheduleThisAction(props) {
  const available = useScheduledTasksAvailable();
  const canCreate = useCanCreateScheduledTasks();
  if (!available || !canCreate || !props.content) return null;
  return <ScheduleThisButton {...props} />;
}
