// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { makeAdminApiCall, getAdminApiErrorMessage } from '../../../api/adminApi';
import { browserTimezone } from '../../../api';
import { getLocalizedContent } from '../../../utils/localizeContent';
import AdminBreadcrumb from '../components/AdminBreadcrumb';
import ScheduleBuilder from '../../tasks/components/ScheduleBuilder';
import { TaskStatusBadge } from '../../tasks/components/TaskBadges';
import { useScheduledTaskLimits } from '../../tasks/hooks/useScheduledTasksConfig';
import { formToSchedule, responseData, scheduleToForm } from '../../tasks/utils/taskFormat';
import {
  ADMIN_SCHEDULE_ASSIGNMENTS_PATH,
  ADMIN_SCHEDULED_TASKS_PAGE
} from '../utils/scheduleAssignmentPaths';

const input =
  'block w-full rounded-lg border border-admin-control-border dark:border-admin-control-border-dark bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-gray-100';
const label = 'block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1';
const card =
  'bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl p-5 space-y-4';

function emptyDraft() {
  return {
    name: '',
    description: '',
    instructions: '',
    appId: '',
    variables: {},
    notify: 'always',
    memory: { enabled: false }
  };
}

/**
 * What a user-specific problem says to an administrator. The server words its
 * messages for the owner ("You do not have access…"); here the user is named.
 *
 * @param {Function} t
 * @param {Object} issue - `{ code, message, userId?, field }`
 * @returns {string}
 */
export function issueText(t, issue) {
  const known = {
    USER_NOT_FOUND: t('admin.scheduledTasks.assigned.issues.USER_NOT_FOUND', 'No such user'),
    USER_INACTIVE: t(
      'admin.scheduledTasks.assigned.issues.USER_INACTIVE',
      'The account is deactivated'
    ),
    PERMISSION_DENIED: t(
      'admin.scheduledTasks.assigned.issues.PERMISSION_DENIED',
      'None of their groups has the "Scheduled tasks" permission'
    ),
    APP_NOT_ACCESSIBLE: t(
      'admin.scheduledTasks.assigned.issues.APP_NOT_ACCESSIBLE',
      'Their groups do not give them this app'
    ),
    MODEL_NOT_ACCESSIBLE: t(
      'admin.scheduledTasks.assigned.issues.MODEL_NOT_ACCESSIBLE',
      'Their groups do not give them this model'
    ),
    TOOL_NOT_AVAILABLE: t(
      'admin.scheduledTasks.assigned.issues.TOOL_NOT_AVAILABLE',
      'The app does not offer them one of the tools'
    )
  };
  return known[issue?.code] || issue?.message || '';
}

/**
 * Admin → Scheduled Tasks → set up a task for users, or change one. Each user
 * gets a task of their own that runs as them: with their permissions, with
 * results in their history. Users can run, pause and delete it; only an
 * administrator changes it.
 */
export default function AdminScheduleAssignmentEditPage() {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const navigate = useNavigate();
  const { assignmentId } = useParams();
  const editing = Boolean(assignmentId) && assignmentId !== 'new';
  const limits = useScheduledTaskLimits();

  const [draft, setDraft] = useState(emptyDraft);
  const [scheduleForm, setScheduleForm] = useState(() =>
    scheduleToForm({ type: 'daily', time: '08:00', timezone: browserTimezone() }, browserTimezone())
  );
  const [selected, setSelected] = useState([]);
  const [members, setMembers] = useState([]);
  const [users, setUsers] = useState(null);
  const [apps, setApps] = useState([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(editing);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [issues, setIssues] = useState([]);

  useEffect(() => {
    let cancelled = false;
    makeAdminApiCall('/admin/auth/users')
      .then(response => {
        if (cancelled) return;
        const list = Object.values(response.data?.users || {}).filter(u => u.active !== false);
        list.sort((a, b) =>
          String(a.name || a.username).localeCompare(String(b.name || b.username))
        );
        setUsers(list);
      })
      .catch(err => !cancelled && setError(getAdminApiErrorMessage(err)));
    makeAdminApiCall('/admin/apps')
      .then(response => {
        if (cancelled) return;
        const items = (response.data?.items ?? response.data ?? []).filter(
          app => app.enabled !== false && app.ownership !== 'user'
        );
        setApps(items);
      })
      .catch(err => !cancelled && setError(getAdminApiErrorMessage(err)));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!editing) return undefined;
    let cancelled = false;
    makeAdminApiCall(`${ADMIN_SCHEDULE_ASSIGNMENTS_PATH}/${encodeURIComponent(assignmentId)}`)
      .then(response => {
        if (cancelled) return;
        const a = response.data;
        setDraft({
          name: a.name || '',
          description: a.description || '',
          instructions: a.instructions || '',
          appId: a.appId || '',
          variables: a.variables || {},
          notify: a.notify || 'always',
          memory: { enabled: a.memory?.enabled === true }
        });
        setScheduleForm(scheduleToForm(a.schedule, browserTimezone()));
        setSelected(a.users.map(u => u.userId));
        setMembers(a.users);
      })
      .catch(err => !cancelled && setError(getAdminApiErrorMessage(err)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [editing, assignmentId]);

  useEffect(() => {
    if (!draft.appId && apps.length > 0) setDraft(prev => ({ ...prev, appId: apps[0].id }));
  }, [apps, draft.appId]);

  const app = useMemo(() => apps.find(a => a.id === draft.appId) || null, [apps, draft.appId]);
  const userName = useMemo(() => {
    const names = new Map();
    for (const u of users || []) names.set(u.id, u.name || u.username || u.id);
    for (const m of members) if (!names.has(m.userId)) names.set(m.userId, m.name || m.userId);
    return id => names.get(id) || id;
  }, [users, members]);
  const memberById = useMemo(() => new Map(members.map(m => [m.userId, m])), [members]);

  const visibleUsers = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!users) return [];
    if (!q) return users;
    return users.filter(u =>
      [u.name, u.username, u.email].some(v =>
        String(v || '')
          .toLowerCase()
          .includes(q)
      )
    );
  }, [users, query]);

  function toggleUser(id) {
    setSelected(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  }

  function setField(key, value) {
    setDraft(prev => ({ ...prev, [key]: value }));
  }

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setIssues([]);
    const body = {
      ...draft,
      variables: Object.keys(draft.variables || {}).length ? draft.variables : null,
      schedule: formToSchedule(scheduleForm),
      userIds: selected,
      timezone: browserTimezone()
    };
    try {
      if (editing) {
        await makeAdminApiCall(
          `${ADMIN_SCHEDULE_ASSIGNMENTS_PATH}/${encodeURIComponent(assignmentId)}`,
          { method: 'PATCH', body }
        );
      } else {
        await makeAdminApiCall(ADMIN_SCHEDULE_ASSIGNMENTS_PATH, { method: 'POST', body });
      }
      navigate(ADMIN_SCHEDULED_TASKS_PAGE, {
        state: {
          notice: editing
            ? t('admin.scheduledTasks.assigned.savedNotice', 'Saved for {{count}} users', {
                count: selected.length
              })
            : t('admin.scheduledTasks.assigned.createdNotice', 'Set up for {{count}} users', {
                count: selected.length
              })
        }
      });
    } catch (err) {
      const data = responseData(err);
      const list = data?.details?.issues || err?.details?.issues;
      if (Array.isArray(list) && list.length > 0) setIssues(list);
      setError(getAdminApiErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  const title = editing
    ? t('admin.scheduledTasks.assigned.editTitle', 'Change a task set up for users')
    : t('admin.scheduledTasks.assigned.newTitle', 'Set up a task for users');

  return (
    <div className="bg-gray-50 dark:bg-gray-950 min-h-screen">
      <div className="max-w-4xl mx-auto py-8 px-4 space-y-6">
        <AdminBreadcrumb
          crumbs={[
            { label: t('admin.nav.overview', 'Overview'), href: '/admin' },
            {
              label: t('admin.nav.scheduledTasks', 'Scheduled Tasks'),
              href: ADMIN_SCHEDULED_TASKS_PAGE
            },
            { label: title }
          ]}
        />
        <div>
          <h1 className="text-2xl font-semibold text-gray-900 dark:text-gray-100">{title}</h1>
          <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
            {t(
              'admin.scheduledTasks.assigned.intro',
              'Each user gets a copy of their own. It runs as that user, with their permissions, and its results appear in their Scheduled page. Users can run, pause or delete their copy, but only an administrator can change it.'
            )}
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-900/20 dark:border-red-800 dark:text-red-300"
          >
            <p>{error}</p>
            {issues.length > 0 && (
              <ul className="mt-2 list-disc pl-5 space-y-1">
                {issues.map(issue => (
                  <li key={`${issue.userId || 'all'}-${issue.field}-${issue.code}`}>
                    {issue.userId ? <strong>{userName(issue.userId)}: </strong> : null}
                    {issueText(t, issue)}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {loading ? (
          <p className="text-sm text-gray-500">{t('common.loading', 'Loading…')}</p>
        ) : (
          <form className="space-y-6" onSubmit={save}>
            <section className={card}>
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">
                  {t('admin.scheduledTasks.assigned.users', 'Users')}
                </h2>
                <span className="text-sm text-gray-600 dark:text-gray-400" aria-live="polite">
                  {t('admin.scheduledTasks.assigned.selectedCount', '{{count}} selected', {
                    count: selected.length
                  })}
                </span>
              </div>
              <input
                type="search"
                className={input}
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder={t('admin.scheduledTasks.assigned.searchUsers', 'Search users')}
                aria-label={t('admin.scheduledTasks.assigned.searchUsers', 'Search users')}
              />
              {!users ? (
                <p className="text-sm text-gray-500">{t('common.loading', 'Loading…')}</p>
              ) : (
                <ul
                  className="max-h-64 overflow-y-auto divide-y divide-gray-100 dark:divide-gray-700 border border-gray-200 dark:border-gray-700 rounded-lg"
                  aria-label={t('admin.scheduledTasks.assigned.users', 'Users')}
                >
                  {visibleUsers.map(u => {
                    const member = memberById.get(u.id);
                    return (
                      <li key={u.id} className="px-3 py-2">
                        <label className="flex items-center gap-3 text-sm text-gray-800 dark:text-gray-200">
                          <input
                            type="checkbox"
                            checked={selected.includes(u.id)}
                            onChange={() => toggleUser(u.id)}
                            className="rounded border-gray-300 text-indigo-600"
                          />
                          <span className="flex-1 min-w-0">
                            <span className="font-medium">{u.name || u.username}</span>
                            <span className="ml-2 text-xs text-gray-500">
                              {u.username}
                              {Array.isArray(u.authMethods) && u.authMethods.length > 0
                                ? ` · ${u.authMethods.join(', ')}`
                                : ''}
                            </span>
                          </span>
                          {member && <TaskStatusBadge status={member.status} />}
                        </label>
                      </li>
                    );
                  })}
                  {visibleUsers.length === 0 && (
                    <li className="px-3 py-2 text-sm text-gray-500">
                      {t('admin.scheduledTasks.assigned.noUsers', 'No users match.')}
                    </li>
                  )}
                </ul>
              )}
              <p className="text-xs text-gray-600 dark:text-gray-400">
                {t(
                  'admin.scheduledTasks.assigned.usersHint',
                  'Everything is checked as each user: a user needs the "Scheduled tasks" permission and access to the app. A user who signs in through an identity provider has only the groups assigned here.'
                )}
              </p>
              {editing && (
                <p className="text-xs text-gray-600 dark:text-gray-400">
                  {t(
                    'admin.scheduledTasks.assigned.removeHint',
                    'Removing a user deletes their copy; the chats of its runs stay in their history.'
                  )}
                </p>
              )}
            </section>

            <section className={card}>
              <div>
                <label htmlFor="asg-name" className={label}>
                  {t('scheduledTasks.fields.name', 'Name')}
                </label>
                <input
                  id="asg-name"
                  className={input}
                  required
                  maxLength={120}
                  value={draft.name}
                  onChange={e => setField('name', e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="asg-description" className={label}>
                  {t('scheduledTasks.fields.description', 'Description')}
                </label>
                <input
                  id="asg-description"
                  className={input}
                  maxLength={1000}
                  value={draft.description}
                  onChange={e => setField('description', e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="asg-app" className={label}>
                  {t('scheduledTasks.fields.app', 'App')}
                </label>
                <select
                  id="asg-app"
                  className={input}
                  value={draft.appId}
                  onChange={e =>
                    setDraft(prev => ({ ...prev, appId: e.target.value, variables: {} }))
                  }
                >
                  {apps.map(a => (
                    <option key={a.id} value={a.id}>
                      {getLocalizedContent(a.name, language) || a.id}
                    </option>
                  ))}
                </select>
              </div>
              {Array.isArray(app?.variables) &&
                app.variables.map(variable => (
                  <div key={variable.name}>
                    <label htmlFor={`asg-var-${variable.name}`} className={label}>
                      {getLocalizedContent(variable.label, language) || variable.name}
                      {variable.required ? ' *' : ''}
                    </label>
                    <input
                      id={`asg-var-${variable.name}`}
                      className={input}
                      required={Boolean(variable.required)}
                      value={draft.variables?.[variable.name] ?? ''}
                      onChange={e =>
                        setDraft(prev => ({
                          ...prev,
                          variables: { ...prev.variables, [variable.name]: e.target.value }
                        }))
                      }
                    />
                  </div>
                ))}
              <div>
                <label htmlFor="asg-instructions" className={label}>
                  {t('scheduledTasks.fields.instructions', 'Instructions')}
                </label>
                <textarea
                  id="asg-instructions"
                  className={`${input} min-h-[8rem]`}
                  required
                  maxLength={limits.maxInstructionLength}
                  value={draft.instructions}
                  onChange={e => setField('instructions', e.target.value)}
                />
              </div>
            </section>

            <section className={card}>
              <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">
                {t('scheduledTasks.fields.schedule', 'Schedule')}
              </h2>
              <ScheduleBuilder
                form={scheduleForm}
                onChange={setScheduleForm}
                staggerMinutes={limits.staggerMinutes}
              />
            </section>

            <section className={card}>
              <div>
                <label htmlFor="asg-notify" className={label}>
                  {t('admin.scheduledTasks.assigned.notify', 'Tell the user')}
                </label>
                <select
                  id="asg-notify"
                  className={input}
                  value={draft.notify}
                  onChange={e => setField('notify', e.target.value)}
                >
                  {['always', 'failure', 'never', ...(draft.memory.enabled ? ['changes'] : [])].map(
                    mode => (
                      <option key={mode} value={mode}>
                        {t(`scheduledTasks.notify.${mode}`, mode)}
                      </option>
                    )
                  )}
                </select>
              </div>
              {limits.memoryEnabled && (
                <label className="inline-flex items-center gap-2 text-sm font-medium text-gray-700 dark:text-gray-300">
                  <input
                    type="checkbox"
                    checked={draft.memory.enabled}
                    onChange={e =>
                      setDraft(prev => ({
                        ...prev,
                        memory: { enabled: e.target.checked },
                        notify:
                          !e.target.checked && prev.notify === 'changes' ? 'always' : prev.notify
                      }))
                    }
                    className="rounded border-gray-300 text-indigo-600"
                  />
                  {t(
                    'admin.scheduledTasks.assigned.memory',
                    'Remember between runs (each user’s own notes)'
                  )}
                </label>
              )}
            </section>

            <div className="flex items-center justify-end gap-3">
              <Link
                to={ADMIN_SCHEDULED_TASKS_PAGE}
                className="px-4 py-2 rounded-lg text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800"
              >
                {t('common.cancel', 'Cancel')}
              </Link>
              <button
                type="submit"
                disabled={saving || selected.length === 0 || !draft.appId}
                className="px-4 py-2 rounded-lg text-sm font-medium bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-60"
              >
                {saving
                  ? t('common.saving', 'Saving…')
                  : editing
                    ? t('common.save', 'Save')
                    : t('admin.scheduledTasks.assigned.create', 'Set up for {{count}} users', {
                        count: selected.length
                      })}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
