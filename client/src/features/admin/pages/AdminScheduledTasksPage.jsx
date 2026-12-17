// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useOptionalAuth } from '../../../shared/contexts/authContextValue';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { makeAdminApiCall, getAdminApiErrorMessage } from '../../../api/adminApi';
import AdminBreadcrumb from '../components/AdminBreadcrumb';
import Modal from '../../../shared/components/Modal';
import {
  ScheduledRunStateBadge,
  RunTriggerLabel,
  TaskStatusBadge
} from '../../tasks/components/TaskBadges';
import { formatDateTime, formatDuration, reasonText } from '../../tasks/utils/taskFormat';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import UnsavedChangesDialog from '../components/UnsavedChangesDialog';
import AdminSaveBar from '../components/AdminSaveBar';
import ImplicitSubmit from '../../../shared/components/ImplicitSubmit';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import { useConfirmAction } from '../hooks/useConfirmAction';
import AssignedSchedulesSection from '../components/AssignedSchedulesSection';
import { ADMIN_SCHEDULES_PATH } from '../../../api/endpoints/schedules';

const input =
  'block w-full rounded-lg border border-admin-control-border dark:border-admin-control-border-dark bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-gray-100';
const card = 'bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl p-5';
const button =
  'px-2.5 py-1 rounded-md text-xs font-medium border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50';

/**
 * The numeric limits, in the order the form shows them, with their bounds. How long run records
 * are kept is set on Limits & retention, not here: one editor per setting, so a stale tab here
 * cannot write an older value back.
 */
const NUMBER_SETTINGS = [
  ['maxTasksPerUser', 0, 10000],
  ['minIntervalMinutes', 1, 44640],
  ['maxConcurrentRuns', 1, 100],
  ['maxConcurrentRunsPerUser', 1, 100],
  ['staggerMinutes', 0, 60],
  ['catchUpWindowHours', 0, 744],
  ['maxConsecutiveFailures', 0, 1000],
  ['approvalTimeoutHours', 1, 744],
  ['maxRunsPerTask', 0, 10000],
  ['maxRunChatsPerTask', 0, 10000],
  ['maxInstructionLength', 100, 100000],
  ['maxRunMinutes', 1, 30],
  ['memoryMaxChars', 1000, 64000],
  ['maxHistoryReadChars', 1000, 50000]
];

const STATUS_FILTERS = ['', 'active', 'paused', 'completed', 'disabled'];

/**
 * Admin → Scheduled Tasks: whether the feature is running, the platform
 * limits, and every user's tasks with the ability to pause, resume, disable
 * or delete any of them and look at their runs. An admin never runs a task
 * or edits one a user saved — a run always acts as its owner. The tasks an admin sets
 * up for users are in `AssignedSchedulesSection`, and changed in
 * `AdminScheduleAssignmentEditPage`.
 */
export default function AdminScheduledTasksPage() {
  const { t, i18n } = useTranslation();
  const auth = useOptionalAuth();
  const viewer = { userId: auth?.user?.id, isAdmin: true };
  const language = i18n.language;
  const [data, setData] = useState(null);
  const [filter, setFilter] = useState('');
  const [error, setError] = useState(null);
  const location = useLocation();
  // "Set up for N users" after the editor saved.
  const [notice, setNotice] = useState(() => location.state?.notice || null);
  const [settings, setSettings] = useState(null);
  // The settings as first loaded or last saved; null until they loaded.
  const [savedSettings, setSavedSettings] = useState(null);
  // The number inputs hold text while typing; compare them as numbers so typing the saved value
  // back counts as unchanged.
  const comparableSettings = useMemo(() => {
    if (!settings) return settings;
    const next = { ...settings };
    for (const [key] of NUMBER_SETTINGS) {
      if (next[key] !== '' && Number.isFinite(Number(next[key]))) next[key] = Number(next[key]);
    }
    return next;
  }, [settings]);
  const { isDirty, blocker } = useUnsavedChanges(savedSettings, comparableSettings);
  const [saving, setSaving] = useState(false);
  // A failed save is reported in the save bar, next to the button that retries it.
  const [saveError, setSaveError] = useState(null);
  const settingsFormRef = useRef(null);
  const [runsFor, setRunsFor] = useState(null);
  const [runs, setRuns] = useState([]);
  const [busy, setBusy] = useState(null);
  const { requestConfirm, dialogProps: confirmDialogProps } = useConfirmAction();

  // Counts the loads of all tasks, so "Set up for users" reloads after a task
  // was paused or deleted in the table below it.
  const [loadCount, setLoadCount] = useState(0);

  const load = useCallback(async () => {
    try {
      const response = await makeAdminApiCall(ADMIN_SCHEDULES_PATH, {
        params: filter ? { status: filter } : {}
      });
      setData(response.data);
      setLoadCount(count => count + 1);
      setSettings(prev => prev || response.data.settings);
      setSavedSettings(prev => prev || response.data.settings);
      setError(null);
    } catch (err) {
      setError(getAdminApiErrorMessage(err));
    }
  }, [filter]);

  useEffect(() => {
    load();
  }, [load]);

  async function saveSettings(event) {
    event.preventDefault();
    setSaving(true);
    setNotice(null);
    setSaveError(null);
    try {
      const body = { enabled: settings.enabled, memoryEnabled: settings.memoryEnabled !== false };
      for (const [key] of NUMBER_SETTINGS) body[key] = Number(settings[key]);
      const response = await makeAdminApiCall(`${ADMIN_SCHEDULES_PATH}/settings`, {
        method: 'PUT',
        body
      });
      setSettings(response.data.settings);
      setSavedSettings(response.data.settings);
      setNotice(
        response.data.changed.length > 0
          ? t('admin.scheduledTasks.saved', 'Settings saved')
          : t('admin.scheduledTasks.unchanged', 'Nothing changed')
      );
      await load();
    } catch (err) {
      setSaveError(getAdminApiErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function setStatus(task, status) {
    setBusy(task.id);
    try {
      await makeAdminApiCall(`${ADMIN_SCHEDULES_PATH}/${encodeURIComponent(task.id)}`, {
        method: 'PATCH',
        body: { status }
      });
      await load();
    } catch (err) {
      setError(getAdminApiErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  /**
   * Named delete of another user's task. A failure stays in the dialog.
   *
   * @param {Object} task
   */
  function remove(task) {
    const owner = task.owner?.name || task.ownerId;
    requestConfirm({
      title: t('admin.scheduledTasks.confirmDelete', 'Delete "{{name}}" of {{owner}}?', {
        name: task.name,
        owner
      }),
      message: t(
        'admin.scheduledTasks.deleteConsequence',
        'The task stops running and its owner can no longer see it or its runs.'
      ),
      confirmLabel: t('admin.confirm.delete', 'Delete'),
      danger: true,
      action: async () => {
        setBusy(task.id);
        try {
          await makeAdminApiCall(`${ADMIN_SCHEDULES_PATH}/${encodeURIComponent(task.id)}`, {
            method: 'DELETE'
          });
          await load();
        } finally {
          setBusy(null);
        }
      }
    });
  }

  /**
   * Named confirmation, then clears the task's memory notes.
   *
   * @param {Object} task
   */
  function clearMemory(task) {
    const owner = task.owner?.name || task.ownerId;
    requestConfirm({
      title: t('admin.scheduledTasks.memory.clearTitle', 'Clear the notes of "{{name}}"?', {
        name: task.name
      }),
      message: t(
        'admin.scheduledTasks.memory.clearConsequence',
        'Its owner, {{owner}}, loses the notes this task has written so far.',
        { owner }
      ),
      confirmLabel: t('admin.scheduledTasks.memory.clearAction', 'Clear notes'),
      danger: true,
      action: async () => {
        setBusy(task.id);
        try {
          await makeAdminApiCall(`${ADMIN_SCHEDULES_PATH}/${encodeURIComponent(task.id)}/memory`, {
            method: 'DELETE'
          });
          await load();
        } finally {
          setBusy(null);
        }
      }
    });
  }

  async function openRuns(task) {
    setRunsFor(task);
    setRuns([]);
    try {
      const response = await makeAdminApiCall(
        `${ADMIN_SCHEDULES_PATH}/${encodeURIComponent(task.id)}/runs`,
        { params: { limit: 50 } }
      );
      setRuns(response.data.items || []);
    } catch (err) {
      setError(getAdminApiErrorMessage(err));
    }
  }

  const status = data?.status;
  const gates = useMemo(
    () =>
      status
        ? [
            [
              'featureEnabled',
              t('admin.scheduledTasks.gates.feature', 'Feature "Scheduled Tasks" is on')
            ],
            [
              'chatPersistence',
              t('admin.scheduledTasks.gates.chats', 'The chat history is available')
            ],
            [
              'platformEnabled',
              t('admin.scheduledTasks.gates.platform', 'Scheduled tasks are enabled below')
            ]
          ]
        : [],
    [status, t]
  );

  return (
    <div className="bg-gray-50 dark:bg-gray-950 min-h-screen">
      <div className="max-w-6xl mx-auto py-8 px-4 space-y-6">
        <AdminBreadcrumb
          crumbs={[
            { label: t('admin.nav.overview', 'Overview'), href: '/admin' },
            { label: t('admin.nav.scheduledTasks', 'Scheduled Tasks') }
          ]}
        />
        <div>
          <h1 className="text-2xl font-semibold text-gray-900 dark:text-gray-100">
            {t('admin.nav.scheduledTasks', 'Scheduled Tasks')}
          </h1>
          <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
            {t(
              'admin.scheduledTasks.intro',
              'Tasks that run by themselves: the ones users saved, and the ones you set up for users. Who may have them is the "Scheduled tasks" permission of a group.'
            )}
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-900/20 dark:border-red-800 dark:text-red-300"
          >
            {error}
          </div>
        )}
        {notice && (
          <div
            role="status"
            className="rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-700 dark:bg-green-900/20 dark:border-green-800 dark:text-green-300"
          >
            {notice}
          </div>
        )}

        {status && (
          <section className={card}>
            <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">
              {status.active
                ? t('admin.scheduledTasks.running', 'Scheduled tasks are running')
                : t('admin.scheduledTasks.notRunning', 'Scheduled tasks are not running')}
            </h2>
            <ul className="mt-2 space-y-1 text-sm">
              {gates.map(([key, text]) => (
                <li
                  key={key}
                  className={
                    status[key]
                      ? 'text-green-700 dark:text-green-400'
                      : 'text-red-600 dark:text-red-400'
                  }
                >
                  {status[key] ? '✓' : '✗'} {text}
                </li>
              ))}
            </ul>
            {!status.featureEnabled && (
              <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">
                <Link to="/admin/features" className="text-indigo-600 hover:underline">
                  {t('admin.scheduledTasks.openFeatures', 'Turn it on under Features')}
                </Link>
              </p>
            )}
          </section>
        )}

        {status?.active && (
          <AssignedSchedulesSection
            requestConfirm={requestConfirm}
            onChanged={load}
            reloadKey={loadCount}
          />
        )}

        {settings && (
          <form ref={settingsFormRef} className={`${card} space-y-4`} onSubmit={saveSettings}>
            <ImplicitSubmit disabled={saving} />
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">
                {t('admin.scheduledTasks.limits', 'Limits')}
              </h2>
              <label className="inline-flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
                <input
                  type="checkbox"
                  checked={settings.enabled}
                  onChange={e => setSettings(prev => ({ ...prev, enabled: e.target.checked }))}
                  className="rounded border-gray-300 text-indigo-600"
                />
                {t('admin.scheduledTasks.enabled', 'Enabled')}
              </label>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {NUMBER_SETTINGS.map(([key, min, max]) => (
                <div key={key}>
                  <label
                    htmlFor={`st-${key}`}
                    className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
                  >
                    {t(`admin.scheduledTasks.settings.${key}`, key)}
                  </label>
                  <input
                    id={`st-${key}`}
                    type="number"
                    min={min}
                    max={max}
                    className={input}
                    value={settings[key]}
                    onChange={e => setSettings(prev => ({ ...prev, [key]: e.target.value }))}
                  />
                </div>
              ))}
            </div>
            <div>
              <label className="inline-flex items-center gap-2 text-sm font-medium text-gray-700 dark:text-gray-300">
                <input
                  id="st-memoryEnabled"
                  type="checkbox"
                  checked={settings.memoryEnabled !== false}
                  aria-describedby="st-memoryEnabled-hint"
                  onChange={e =>
                    setSettings(prev => ({ ...prev, memoryEnabled: e.target.checked }))
                  }
                  className="rounded border-gray-300 text-indigo-600"
                />
                {t('admin.scheduledTasks.settings.memoryEnabled', 'Allow notes between runs')}
              </label>
              <p id="st-memoryEnabled-hint" className="mt-1 text-xs text-gray-500">
                {t(
                  'admin.scheduledTasks.memoryEnabledHint',
                  'Off: runs neither read nor update the notes of a task (the notes are kept), and "Only when something changed" notifies after every run.'
                )}
              </p>
            </div>
            <p className="text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
              {t(
                'admin.scheduledTasks.runRetentionMoved',
                'How long run records are kept is set under Limits & retention.'
              )}{' '}
              <Link
                to="/admin/limits"
                className={
                  'font-medium text-indigo-700 underline hover:text-indigo-900 dark:text-indigo-300 dark:hover:text-indigo-200' /* palette-ok: admin link primary-700/300 with 900/200 hover, as the other admin links; no token */
                }
              >
                {t('admin.scheduledTasks.runRetentionMovedLink', 'Open Limits & retention')}
              </Link>
            </p>
            <p className="text-xs text-gray-500">
              {t(
                'admin.scheduledTasks.zeroHint',
                '0 turns off the per-user task limit, the auto-pause after failures, run record retention and the run chat cap.'
              )}
            </p>
          </form>
        )}

        <section className={card}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">
              {t('admin.scheduledTasks.allTasks', 'All tasks')}
              {data?.items ? ` (${data.items.length})` : ''}
            </h2>
            <select
              aria-label={t('admin.scheduledTasks.filter', 'Filter by status')}
              className="rounded-lg border border-admin-control-border dark:border-admin-control-border-dark bg-white dark:bg-gray-800 px-3 py-1.5 text-sm"
              value={filter}
              onChange={e => setFilter(e.target.value)}
            >
              {STATUS_FILTERS.map(value => (
                <option key={value || 'all'} value={value}>
                  {value
                    ? t(`scheduledTasks.status.${value}`, value)
                    : t('admin.scheduledTasks.all', 'All')}
                </option>
              ))}
            </select>
          </div>
          {!data ? (
            <p className="mt-4 text-sm text-gray-500">{t('common.loading', 'Loading…')}</p>
          ) : data.items.length === 0 ? (
            <p className="mt-4 text-sm text-gray-500">
              {t('admin.scheduledTasks.none', 'No scheduled tasks.')}
            </p>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead>
                  <tr className="text-left text-xs uppercase tracking-wide text-gray-500">
                    <th className="py-2 pr-4">{t('admin.scheduledTasks.columns.task', 'Task')}</th>
                    <th className="py-2 pr-4">
                      {t('admin.scheduledTasks.columns.owner', 'Owner')}
                    </th>
                    <th className="py-2 pr-4">
                      {t('admin.scheduledTasks.columns.schedule', 'Schedule')}
                    </th>
                    <th className="py-2 pr-4">
                      {t('admin.scheduledTasks.columns.status', 'Status')}
                    </th>
                    <th className="py-2 pr-4">
                      {t('admin.scheduledTasks.columns.lastRun', 'Last run')}
                    </th>
                    <th className="py-2 pr-4">
                      {t('admin.scheduledTasks.columns.failures', 'Failures')}
                    </th>
                    <th className="py-2 pr-4">
                      {t('admin.scheduledTasks.columns.memory', 'Notes')}
                    </th>
                    <th className="py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                  {data.items.map(task => (
                    <tr key={task.id} className="align-top">
                      <td className="py-2 pr-4">
                        <div className="font-medium text-gray-900 dark:text-gray-100">
                          {task.name}
                        </div>
                        <div className="text-xs text-gray-500">{task.appId}</div>
                      </td>
                      <td className="py-2 pr-4 text-gray-700 dark:text-gray-300">
                        {task.owner?.name || task.owner?.username || task.ownerId}
                        {task.managed && (
                          <div className="text-xs text-admin-fg-muted dark:text-admin-fg-muted-dark">
                            {t('admin.scheduledTasks.assigned.setUpBy', 'Set up by {{name}}', {
                              name: task.managed.createdBy?.name || task.managed.createdBy?.username
                            })}
                          </div>
                        )}
                      </td>
                      <td className="py-2 pr-4 text-gray-700 dark:text-gray-300 max-w-xs">
                        {task.scheduleDescription}
                      </td>
                      <td className="py-2 pr-4">
                        <TaskStatusBadge status={task.status} />
                        {task.statusReason?.message && task.status !== 'active' && (
                          <div className="mt-1 text-xs text-gray-500 max-w-xs">
                            {reasonText(t, task.statusReason)}
                          </div>
                        )}
                      </td>
                      <td className="py-2 pr-4">
                        {task.lastRun ? (
                          <div className="space-y-1">
                            <ScheduledRunStateBadge status={task.lastRun.status} />
                            <div className="text-xs text-gray-500">
                              {formatDateTime(
                                task.lastRun.finishedAt || task.lastRun.startedAt,
                                language
                              )}
                            </div>
                          </div>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="py-2 pr-4 text-gray-700 dark:text-gray-300">
                        {task.consecutiveFailures || 0}
                      </td>
                      <td className="py-2 pr-4 text-gray-700 dark:text-gray-300">
                        {task.memorySummary ? (
                          <div className="space-y-1">
                            <div>
                              {t(
                                'admin.scheduledTasks.memory.summary',
                                '{{chars}} chars · v{{version}} · {{updatedAt}}',
                                {
                                  chars: task.memorySummary.chars,
                                  version: task.memorySummary.version,
                                  updatedAt: formatDateTime(task.memorySummary.updatedAt, language)
                                }
                              )}
                            </div>
                            {task.memorySummary.chars > 0 && (
                              <button
                                type="button"
                                className={`${button} text-red-600`}
                                disabled={busy === task.id}
                                onClick={() => clearMemory(task)}
                              >
                                {t('admin.scheduledTasks.memory.clear', 'Clear notes')}
                              </button>
                            )}
                          </div>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="py-2 whitespace-nowrap space-x-1">
                        <button type="button" className={button} onClick={() => openRuns(task)}>
                          {t('admin.scheduledTasks.runs', 'Runs')}
                        </button>
                        {task.status === 'active' ? (
                          <button
                            type="button"
                            className={button}
                            disabled={busy === task.id}
                            onClick={() => setStatus(task, 'paused')}
                          >
                            {t('scheduledTasks.pause', 'Pause')}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className={button}
                            disabled={busy === task.id}
                            onClick={() => setStatus(task, 'active')}
                          >
                            {t('scheduledTasks.resume', 'Resume')}
                          </button>
                        )}
                        {task.status !== 'disabled' && (
                          <button
                            type="button"
                            className={button}
                            disabled={busy === task.id}
                            onClick={() => setStatus(task, 'disabled')}
                          >
                            {t('admin.scheduledTasks.disable', 'Disable')}
                          </button>
                        )}
                        <button
                          type="button"
                          className={`${button} text-red-600`}
                          disabled={busy === task.id}
                          onClick={() => remove(task)}
                        >
                          {t('common.delete', 'Delete')}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      <Modal isOpen={!!runsFor} onClose={() => setRunsFor(null)} maxWidthClassName="max-w-3xl">
        <div className="p-6">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
            {t('admin.scheduledTasks.runsOf', 'Runs of "{{name}}"', { name: runsFor?.name })}
          </h2>
          {runs.length === 0 ? (
            <p className="mt-4 text-sm text-gray-500">
              {t('scheduledTasks.noRuns', 'No runs yet.')}
            </p>
          ) : (
            <table className="mt-4 min-w-full text-sm">
              <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                {runs.map(run => (
                  <tr key={run.id}>
                    <td className="py-2 pr-3">
                      <ScheduledRunStateBadge status={run.status} />
                    </td>
                    <td className="py-2 pr-3 text-gray-700 dark:text-gray-300">
                      <RunTriggerLabel trigger={run.trigger} />
                    </td>
                    <td className="py-2 pr-3 text-gray-700 dark:text-gray-300 whitespace-nowrap">
                      {formatDateTime(run.scheduledFor, language)}
                    </td>
                    <td className="py-2 pr-3 text-gray-700 dark:text-gray-300">
                      {formatDuration(run.durationMs) || '—'}
                    </td>
                    <td className="py-2 text-gray-600 dark:text-gray-400">
                      {reasonText(t, { ...run.reason, missedSlots: run.missedSlots }, viewer)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="mt-4 flex justify-end">
            <button type="button" className={button} onClick={() => setRunsFor(null)}>
              {t('common.close', 'Close')}
            </button>
          </div>
        </div>
      </Modal>
      <AdminSaveBar
        dirty={Boolean(settings) && isDirty}
        saving={saving}
        onSave={() => settingsFormRef.current?.requestSubmit()}
        onDiscard={() => {
          setSettings(savedSettings);
          setSaveError(null);
        }}
        message={saveError || undefined}
      />
      <UnsavedChangesDialog blocker={blocker} />
      <ConfirmDialog {...confirmDialogProps} />
    </div>
  );
}
