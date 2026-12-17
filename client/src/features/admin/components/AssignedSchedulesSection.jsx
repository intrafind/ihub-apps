// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { makeAdminApiCall, getAdminApiErrorMessage } from '../../../api/adminApi';
import { formatDateTime } from '../../tasks/utils/taskFormat';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import {
  ADMIN_SCHEDULE_ASSIGNMENTS_PATH,
  assignmentEditPath
} from '../utils/scheduleAssignmentPaths';

const card = 'bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl p-5';
const button =
  'px-2.5 py-1 rounded-md text-xs font-medium border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50';

/** How many of an assignment's users have their task in each status. */
export function statusCounts(assignment) {
  const counts = {};
  for (const user of assignment.users || []) counts[user.status] = (counts[user.status] || 0) + 1;
  return counts;
}

/**
 * The tasks an administrator set up for users, on Admin → Scheduled Tasks:
 * one row per assigned task with its users, and the actions that apply to
 * every user's copy at once.
 *
 * @param {Object} props
 * @param {(request: Object) => void} props.requestConfirm - From `useConfirmAction`.
 * @param {() => void} [props.onChanged] - After a change, to reload the list of all tasks.
 * @param {number} [props.reloadKey] - Changes when the page reloaded its tasks (a copy may
 *   have been paused or deleted there), to reload this list too.
 */
export default function AssignedSchedulesSection({ requestConfirm, onChanged, reloadKey }) {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const [items, setItems] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const announce = useAnnounce();

  const load = useCallback(async () => {
    try {
      const response = await makeAdminApiCall(ADMIN_SCHEDULE_ASSIGNMENTS_PATH);
      setItems(response.data.items || []);
      setError(null);
    } catch (err) {
      setError(getAdminApiErrorMessage(err));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load, reloadKey]);

  async function act(assignment, action) {
    setBusy(assignment.id);
    try {
      await makeAdminApiCall(
        `${ADMIN_SCHEDULE_ASSIGNMENTS_PATH}/${encodeURIComponent(assignment.id)}/_${action}`,
        { method: 'POST' }
      );
      await load();
      onChanged?.();
    } catch (err) {
      const text = getAdminApiErrorMessage(err);
      setError(text);
      announce(text);
    } finally {
      setBusy(null);
    }
  }

  function remove(assignment) {
    requestConfirm({
      title: t('admin.scheduledTasks.assigned.confirmDelete', 'Delete "{{name}}" for every user?', {
        name: assignment.name
      }),
      message: t(
        'admin.scheduledTasks.assigned.deleteConsequence',
        'The task stops for all {{count}} users and disappears from their Scheduled tasks page. The chats of past runs stay in their history.',
        { count: assignment.users.length }
      ),
      confirmLabel: t('admin.confirm.delete', 'Delete'),
      danger: true,
      action: async () => {
        setBusy(assignment.id);
        try {
          await makeAdminApiCall(
            `${ADMIN_SCHEDULE_ASSIGNMENTS_PATH}/${encodeURIComponent(assignment.id)}`,
            { method: 'DELETE' }
          );
          await load();
          onChanged?.();
        } finally {
          setBusy(null);
        }
      }
    });
  }

  return (
    <section className={card} aria-labelledby="assigned-schedules-title">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2
            id="assigned-schedules-title"
            className="text-base font-semibold text-gray-900 dark:text-gray-100"
          >
            {t('admin.scheduledTasks.assigned.title', 'Set up for users')}
            {items ? ` (${items.length})` : ''}
          </h2>
          <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
            {t(
              'admin.scheduledTasks.assigned.sectionIntro',
              'Tasks you give to one or many users. Each runs as its user, never as you.'
            )}
          </p>
        </div>
        <Link
          to={assignmentEditPath()}
          className="px-3 py-1.5 rounded-lg text-sm font-medium bg-indigo-600 text-white hover:bg-indigo-700"
        >
          {t('admin.scheduledTasks.assigned.new', 'Set up a task for users')}
        </Link>
      </div>
      {error && <p className="mt-3 text-sm text-red-600 dark:text-red-400">{error}</p>}
      {!items ? (
        <p className="mt-4 text-sm text-gray-500">{t('common.loading', 'Loading…')}</p>
      ) : items.length === 0 ? (
        <p className="mt-4 text-sm text-gray-500">
          {t('admin.scheduledTasks.assigned.none', 'No task is set up for users yet.')}
        </p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-gray-500">
                <th className="py-2 pr-4">{t('admin.scheduledTasks.columns.task', 'Task')}</th>
                <th className="py-2 pr-4">{t('admin.scheduledTasks.assigned.users', 'Users')}</th>
                <th className="py-2 pr-4">
                  {t('admin.scheduledTasks.columns.schedule', 'Schedule')}
                </th>
                <th className="py-2 pr-4">
                  {t('admin.scheduledTasks.assigned.changed', 'Last changed')}
                </th>
                <th className="py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
              {items.map(assignment => {
                const counts = statusCounts(assignment);
                const names = assignment.users.map(u => u.name || u.username || u.userId);
                return (
                  <tr key={assignment.id} className="align-top">
                    <td className="py-2 pr-4">
                      <div className="font-medium text-gray-900 dark:text-gray-100">
                        {assignment.name}
                      </div>
                      <div className="text-xs text-gray-500">{assignment.appId}</div>
                    </td>
                    <td className="py-2 pr-4 text-gray-700 dark:text-gray-300 max-w-xs">
                      <div>
                        {names.slice(0, 3).join(', ')}
                        {names.length > 3
                          ? ` ${t('admin.scheduledTasks.assigned.andMore', '+{{count}} more', {
                              count: names.length - 3
                            })}`
                          : ''}
                      </div>
                      <div className="text-xs text-gray-500">
                        {Object.entries(counts)
                          .map(
                            ([status, count]) =>
                              `${count} ${t(`scheduledTasks.status.${status}`, status)}`
                          )
                          .join(' · ')}
                      </div>
                    </td>
                    <td className="py-2 pr-4 text-gray-700 dark:text-gray-300 max-w-xs">
                      {assignment.scheduleDescription}
                    </td>
                    <td className="py-2 pr-4 text-gray-700 dark:text-gray-300">
                      <div>{assignment.updatedBy?.name || assignment.updatedBy?.username}</div>
                      <div className="text-xs text-gray-500">
                        {formatDateTime(assignment.updatedAt, language)}
                      </div>
                    </td>
                    <td className="py-2 whitespace-nowrap space-x-1">
                      <Link
                        to={assignmentEditPath(assignment.id)}
                        className={`${button} inline-block`}
                        aria-label={t(
                          'admin.scheduledTasks.assigned.editNamed',
                          'Change "{{name}}"',
                          {
                            name: assignment.name
                          }
                        )}
                      >
                        {t('admin.scheduledTasks.assigned.edit', 'Change')}
                      </Link>
                      {counts.active ? (
                        <button
                          type="button"
                          className={button}
                          disabled={busy === assignment.id}
                          onClick={() => act(assignment, 'pause')}
                        >
                          {t('admin.scheduledTasks.assigned.pauseAll', 'Pause for all')}
                        </button>
                      ) : null}
                      {assignment.users.some(
                        u => u.status === 'paused' && u.statusReason?.code === 'PAUSED_BY_ADMIN'
                      ) ? (
                        <button
                          type="button"
                          className={button}
                          disabled={busy === assignment.id}
                          onClick={() => act(assignment, 'resume')}
                        >
                          {t('scheduledTasks.resume', 'Resume')}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className={`${button} text-red-600 dark:text-red-400`}
                        disabled={busy === assignment.id}
                        onClick={() => remove(assignment)}
                      >
                        {t('common.delete', 'Delete')}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
