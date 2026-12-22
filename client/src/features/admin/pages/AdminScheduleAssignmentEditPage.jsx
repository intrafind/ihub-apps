// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { makeAdminApiCall, getAdminApiErrorMessage } from '../../../api/adminApi';
import {
  browserTimezone,
  fetchModels,
  fetchScheduledTaskAppTools,
  scheduleAssignmentFilesApi
} from '../../../api';
import { ADMIN_SCHEDULE_ASSIGNMENTS_PATH } from '../../../api/endpoints/schedules';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import ImplicitSubmit from '../../../shared/components/ImplicitSubmit';
import AdminBreadcrumb from '../components/AdminBreadcrumb';
import AdminSaveBar from '../components/AdminSaveBar';
import UnsavedChangesDialog from '../components/UnsavedChangesDialog';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import ScheduleBuilder from '../../tasks/components/ScheduleBuilder';
import TaskToolsSection from '../../tasks/components/TaskToolsSection';
import TaskScopesSection from '../../tasks/components/TaskScopesSection';
import TaskFilesSection from '../../tasks/components/TaskFilesSection';
import { taskFileErrorText } from '../../tasks/utils/taskSourceErrors';
import {
  RunVariablesHelp,
  TaskRunSettings,
  TaskVariableFields,
  retentionToTask
} from '../../tasks/components/TaskFormParts';
import { uploadErrorCode } from '../../chat/utils/chatFileUpload';
import useIntegrationScopes from '../../chat/hooks/useIntegrationScopes';
import {
  initialToolSelection,
  normalizeToolOptions,
  selectionToTask
} from '../../tasks/utils/taskTools';
import { TaskStatusBadge } from '../../tasks/components/TaskBadges';
import { useScheduledTaskLimits } from '../../tasks/hooks/useScheduledTasksConfig';
import { formToSchedule, responseData, scheduleToForm } from '../../tasks/utils/taskFormat';
import { ADMIN_SCHEDULED_TASKS_PAGE, assignmentEditPath } from '../utils/scheduleAssignmentPaths';

const input =
  'block w-full rounded-lg border border-line-control bg-control px-3 py-2 text-sm text-fg';
const label = 'block text-sm font-medium text-fg-secondary mb-1';
const card = 'bg-surface border border-line rounded-xl p-5 space-y-4';

function emptyDraft() {
  return {
    name: '',
    description: '',
    instructions: '',
    appId: '',
    modelId: '',
    variables: {},
    integrationScopes: {},
    projectIds: [],
    notify: 'always',
    memory: { enabled: false },
    retention: { maxRuns: '', maxAgeDays: '' }
  };
}

/**
 * The tool options of an app as an administrator sets them up for others: a
 * new task starts from the app's defaults, never the administrator's own, and
 * the administrator's connections say nothing about a user's.
 *
 * @param {Object} response - `GET /api/schedules/_apps/:appId/tools`
 * @returns {import('../../tasks/utils/taskTools').TaskToolOptions}
 */
export function adminToolOptions(response) {
  const options = normalizeToolOptions(response);
  return {
    ...options,
    defaults: { ...options.appDefaults, source: 'app' },
    integrations: options.integrations.map(row => ({ ...row, connection: null }))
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
    ),
    INTEGRATION_SCOPE_NOT_ALLOWED: t(
      'admin.scheduledTasks.assigned.issues.INTEGRATION_SCOPE_NOT_ALLOWED',
      'They cannot search where the task searches'
    ),
    PAGE_NOT_ACCESSIBLE: t(
      'admin.scheduledTasks.assigned.issues.PAGE_NOT_ACCESSIBLE',
      'They may not open one of the iHub pages'
    ),
    PROJECT_NOT_AVAILABLE: t(
      'admin.scheduledTasks.assigned.issues.PROJECT_NOT_AVAILABLE',
      'They may not use one of the projects'
    ),
    PROJECT_NOT_ALLOWED: t(
      'admin.scheduledTasks.assigned.issues.PROJECT_NOT_ALLOWED',
      'The app does not work with one of the projects'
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
  const { assignmentId } = useParams();
  // A task just set up opens here under its id: a fresh form for it.
  return <AssignmentForm key={assignmentId || 'new'} />;
}

function AssignmentForm() {
  const { t, i18n } = useTranslation();
  const location = useLocation();
  const language = i18n.language;
  const navigate = useNavigate();
  const { assignmentId } = useParams();
  const editing = Boolean(assignmentId) && assignmentId !== 'new';
  const limits = useScheduledTaskLimits();

  const [draft, setDraft] = useState(emptyDraft);
  const [initialSchedule] = useState(() =>
    scheduleToForm({ type: 'daily', time: '08:00', timezone: browserTimezone() }, browserTimezone())
  );
  const [scheduleForm, setScheduleForm] = useState(initialSchedule);
  const [selected, setSelected] = useState([]);
  const [members, setMembers] = useState([]);
  const [users, setUsers] = useState(null);
  const [apps, setApps] = useState([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(editing);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(() =>
    location.state?.fileErrors?.length
      ? `${t(
          'admin.scheduledTasks.assigned.someFilesFailed',
          'The task was set up, but some sources could not be added:'
        )} ${location.state.fileErrors.join('; ')}`
      : null
  );
  const [issues, setIssues] = useState([]);
  // The form as loaded (or, for a new task, as first shown): the baseline of the
  // unsaved-changes guard and of Discard. Null until then, so it is never dirty early.
  const [baseline, setBaseline] = useState(null);
  const formRef = useRef(null);
  const announce = useAnnounce();
  const [models, setModels] = useState([]);
  // Sources picked while the task is set up; they go up once it exists.
  const [stagedSources, setStagedSources] = useState([]);
  // The app's tool options (plus the `appId` they belong to), the app whose
  // options could not be loaded, and a counter "Retry" bumps.
  const [toolOptions, setToolOptions] = useState(null);
  const [toolsFailedFor, setToolsFailedFor] = useState(null);
  const [toolsAttempt, setToolsAttempt] = useState(0);
  const [toolSelection, setToolSelection] = useState({ enabledTools: [], websearchEnabled: false });
  const [toolsLegacy, setToolsLegacy] = useState(false);
  const [savedAppId, setSavedAppId] = useState(null);
  // Where the tool selection starts once the app's options are loaded (see
  // `initialToolSelection`): the saved task, or the app's defaults. Null while
  // a saved task loads.
  const toolSourceRef = useRef(editing ? null : { kind: 'new' });
  const current = useMemo(
    () => ({ draft, scheduleForm, selected, tools: toolSelection }),
    [draft, scheduleForm, selected, toolSelection]
  );
  const { isDirty, blocker, markSaved } = useUnsavedChanges(baseline, current);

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
        // A new task starts with the first app; that form is its baseline.
        if (!editing && items.length > 0) {
          const appId = items[0].id;
          setDraft(prev => (prev.appId ? prev : { ...prev, appId }));
          setBaseline(
            prev =>
              prev ?? {
                draft: { ...emptyDraft(), appId },
                scheduleForm: initialSchedule,
                selected: [],
                tools: null
              }
          );
        }
      })
      .catch(err => !cancelled && setError(getAdminApiErrorMessage(err)));
    return () => {
      cancelled = true;
    };
  }, [editing, initialSchedule]);

  useEffect(() => {
    if (!editing) return undefined;
    let cancelled = false;
    makeAdminApiCall(`${ADMIN_SCHEDULE_ASSIGNMENTS_PATH}/${encodeURIComponent(assignmentId)}`)
      .then(response => {
        if (cancelled) return;
        const a = response.data;
        const loaded = {
          draft: {
            name: a.name || '',
            description: a.description || '',
            instructions: a.instructions || '',
            appId: a.appId || '',
            modelId: a.modelId || '',
            variables: a.variables || {},
            integrationScopes: a.integrationScopes || {},
            projectIds: a.projectIds || [],
            notify: a.notify || 'always',
            memory: { enabled: a.memory?.enabled === true },
            retention: {
              maxRuns: a.retention?.maxRuns ?? '',
              maxAgeDays: a.retention?.maxAgeDays ?? ''
            }
          },
          scheduleForm: scheduleToForm(a.schedule, browserTimezone()),
          selected: a.users.map(u => u.userId),
          tools: null
        };
        setSavedAppId(a.appId);
        toolSourceRef.current = {
          kind: 'task',
          appId: a.appId,
          enabledTools: a.enabledTools ?? null,
          websearchEnabled: a.websearchEnabled ?? null
        };
        setDraft(loaded.draft);
        setScheduleForm(loaded.scheduleForm);
        setSelected(loaded.selected);
        setMembers(a.users);
        setBaseline(loaded);
      })
      .catch(err => !cancelled && setError(getAdminApiErrorMessage(err)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [editing, assignmentId]);

  useEffect(() => {
    let cancelled = false;
    fetchModels()
      .then(list => !cancelled && setModels(Array.isArray(list) ? list : []))
      .catch(() => !cancelled && setModels([]));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const source = toolSourceRef.current;
    if (!draft.appId || !source) return undefined;
    const start = !source.appId || source.appId === draft.appId ? source : { kind: 'new' };
    let cancelled = false;
    fetchScheduledTaskAppTools(draft.appId)
      .then(result => {
        if (cancelled) return;
        const options = adminToolOptions(result);
        const initial = initialToolSelection(options, start);
        const tools = {
          enabledTools: initial.enabledTools,
          websearchEnabled: initial.websearchEnabled
        };
        toolSourceRef.current = { kind: 'new' };
        setToolOptions({ ...options, appId: draft.appId });
        setToolSelection(tools);
        setToolsLegacy(initial.legacy);
        // The selection the form starts with is part of its baseline.
        setBaseline(prev =>
          prev && prev.tools === null && prev.draft.appId === draft.appId
            ? { ...prev, tools }
            : prev
        );
      })
      .catch(() => {
        if (cancelled) return;
        setToolOptions(null);
        setToolsFailedFor(draft.appId);
      });
    return () => {
      cancelled = true;
    };
  }, [draft.appId, loading, toolsAttempt]);

  function discard() {
    if (!baseline) return;
    if (baseline.tools) {
      toolSourceRef.current = {
        kind: 'task',
        appId: baseline.draft.appId,
        ...baseline.tools
      };
      setToolSelection(baseline.tools);
    }
    setDraft(baseline.draft);
    setScheduleForm(baseline.scheduleForm);
    setSelected(baseline.selected);
    setError(null);
    setIssues([]);
  }

  function fail(text, list = []) {
    setIssues(list);
    setError(text);
    announce(text);
  }

  const app = useMemo(() => apps.find(a => a.id === draft.appId) || null, [apps, draft.appId]);
  const appModels = useMemo(() => {
    if (!app || app.disallowModelSelection) return [];
    const allowed = Array.isArray(app.allowedModels) && app.allowedModels.length > 0;
    return models.filter(model => !allowed || app.allowedModels.includes(model.id));
  }, [app, models]);
  const {
    integrations: scopeIntegrations,
    scopes: pickedScopes,
    setScope
  } = useIntegrationScopes({
    app,
    modelId: draft.modelId || undefined,
    language,
    selected: draft.integrationScopes,
    onChange: integrationScopes => setField('integrationScopes', integrationScopes)
  });

  const currentToolOptions = toolOptions?.appId === draft.appId ? toolOptions : null;
  const toolsFailed = !currentToolOptions && toolsFailedFor === draft.appId;
  // A task is not set up without its tools; a saved one keeps its tools when
  // they cannot be loaded, unless it moves to another app.
  const keepsSavedTools = editing && draft.appId === savedAppId;
  const toolsBlockSave = !currentToolOptions && !keepsSavedTools;
  const retryTools = () => {
    setToolsFailedFor(null);
    setToolsAttempt(attempt => attempt + 1);
  };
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

  const setMemory = enabled =>
    setDraft(prev => ({
      ...prev,
      memory: { enabled },
      notify: !enabled && prev.notify === 'changes' ? 'always' : prev.notify
    }));

  function pickApp(appId) {
    // Another app: its tools start from its defaults.
    toolSourceRef.current = { kind: 'new' };
    setToolsFailedFor(null);
    setDraft(prev => ({ ...prev, appId, modelId: '', variables: {}, integrationScopes: {} }));
  }

  async function save(event) {
    event.preventDefault();
    if (selected.length === 0) {
      fail(t('admin.scheduledTasks.assigned.pickUsers', 'Pick at least one user.'));
      return;
    }
    if (toolsBlockSave) {
      fail(
        t(
          'admin.scheduledTasks.assigned.toolsFailed',
          "The app's tools could not be loaded. Try again before you save."
        )
      );
      return;
    }
    setSaving(true);
    setError(null);
    setIssues([]);
    const body = {
      name: draft.name,
      description: draft.description,
      instructions: draft.instructions,
      appId: draft.appId,
      modelId: draft.modelId || null,
      variables: Object.keys(draft.variables || {}).length ? draft.variables : null,
      // Always an explicit selection; without the app's options a saved task
      // keeps what it has.
      ...(currentToolOptions ? selectionToTask(currentToolOptions, toolSelection) : {}),
      integrationScopes: scopeIntegrations.length > 0 ? pickedScopes : draft.integrationScopes,
      projectIds: draft.projectIds.length ? draft.projectIds : null,
      notify: draft.notify,
      memory: { enabled: draft.memory?.enabled === true },
      retention: retentionToTask(draft.retention),
      schedule: formToSchedule(scheduleForm),
      userIds: selected,
      timezone: browserTimezone()
    };
    try {
      let savedId = assignmentId;
      if (editing) {
        await makeAdminApiCall(
          `${ADMIN_SCHEDULE_ASSIGNMENTS_PATH}/${encodeURIComponent(assignmentId)}`,
          { method: 'PATCH', body }
        );
      } else {
        const response = await makeAdminApiCall(ADMIN_SCHEDULE_ASSIGNMENTS_PATH, {
          method: 'POST',
          body
        });
        savedId = response.data?.id;
      }
      markSaved();
      // The sources of a new task go up now that it exists. One the server
      // refuses leaves the task set up: the form opens on it, so the source can
      // be added again.
      const failed = [];
      if (!editing && savedId) {
        for (const source of stagedSources) {
          try {
            await scheduleAssignmentFilesApi.upload(savedId, source.payload);
          } catch (uploadError) {
            failed.push(`${source.name}: ${taskFileErrorText(uploadErrorCode(uploadError), t)}`);
          }
        }
      }
      if (failed.length > 0) {
        navigate(assignmentEditPath(savedId), { replace: true, state: { fileErrors: failed } });
        return;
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
      fail(getAdminApiErrorMessage(err), Array.isArray(list) ? list : []);
    } finally {
      setSaving(false);
    }
  }

  const title = editing
    ? t('admin.scheduledTasks.assigned.editTitle', 'Change a task set up for users')
    : t('admin.scheduledTasks.assigned.newTitle', 'Set up a task for users');

  return (
    <div className="bg-sunken min-h-screen">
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
          <h1 className="text-2xl font-semibold text-fg">{title}</h1>
          <p className="mt-1 text-sm text-fg-tertiary">
            {t(
              'admin.scheduledTasks.assigned.intro',
              'Each user gets a copy of their own. It runs as that user, with their permissions, and its results appear in their Scheduled page. Users can run, pause or delete their copy, but only an administrator can change it.'
            )}
          </p>
        </div>

        {error && (
          <div className="rounded-lg border border-line bg-danger-subtle px-4 py-3 text-sm text-danger-strong">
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
          <p className="text-sm text-fg-muted">{t('common.loading', 'Loading…')}</p>
        ) : (
          <form ref={formRef} className="space-y-6" onSubmit={save}>
            <ImplicitSubmit disabled={saving || toolsBlockSave} />
            <section className={card}>
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-base font-semibold text-fg">
                  {t('admin.scheduledTasks.assigned.users', 'Users')}
                </h2>
                <span className="text-sm text-fg-tertiary">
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
                <p className="text-sm text-fg-muted">{t('common.loading', 'Loading…')}</p>
              ) : (
                <ul
                  className="max-h-64 overflow-y-auto divide-y divide-line border border-line rounded-lg"
                  aria-label={t('admin.scheduledTasks.assigned.users', 'Users')}
                >
                  {visibleUsers.map(u => {
                    const member = memberById.get(u.id);
                    return (
                      <li key={u.id} className="px-3 py-2">
                        <label className="flex items-center gap-3 text-sm text-fg-emphasis">
                          <input
                            type="checkbox"
                            checked={selected.includes(u.id)}
                            onChange={() => toggleUser(u.id)}
                            className="rounded border-line-control accent-primary"
                          />
                          <span className="flex-1 min-w-0">
                            <span className="font-medium">{u.name || u.username}</span>
                            <span className="ml-2 text-xs text-fg-muted">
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
                    <li className="px-3 py-2 text-sm text-fg-muted">
                      {t('admin.scheduledTasks.assigned.noUsers', 'No users match.')}
                    </li>
                  )}
                </ul>
              )}
              <p className="text-xs text-fg-tertiary">
                {t(
                  'admin.scheduledTasks.assigned.usersHint',
                  'Everything is checked as each user: a user needs the "Scheduled tasks" permission and access to the app. A user who signs in through an identity provider has the groups assigned here until their next sign-in.'
                )}
              </p>
              {editing && (
                <p className="text-xs text-fg-tertiary">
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
            </section>

            <section className={card}>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="asg-app" className={label}>
                    {t('scheduledTasks.fields.app', 'App')}
                  </label>
                  <select
                    id="asg-app"
                    className={input}
                    value={draft.appId}
                    onChange={e => pickApp(e.target.value)}
                  >
                    {!app && draft.appId && <option value={draft.appId}>{draft.appId}</option>}
                    {apps.map(a => (
                      <option key={a.id} value={a.id}>
                        {getLocalizedContent(a.name, language) || a.id}
                      </option>
                    ))}
                  </select>
                </div>
                {appModels.length > 0 && (
                  <div>
                    <label htmlFor="asg-model" className={label}>
                      {t('scheduledTasks.fields.model', 'Model')}
                    </label>
                    <select
                      id="asg-model"
                      className={input}
                      value={draft.modelId}
                      onChange={e => setField('modelId', e.target.value)}
                    >
                      <option value="">
                        {t('scheduledTasks.fields.appDefaultModel', "App's default")}
                      </option>
                      {appModels.map(model => (
                        <option key={model.id} value={model.id}>
                          {getLocalizedContent(model.name, language) || model.id}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
              <TaskVariableFields
                variables={app?.variables}
                values={draft.variables}
                onChange={(name, value) =>
                  setDraft(prev => ({ ...prev, variables: { ...prev.variables, [name]: value } }))
                }
                idPrefix="asg"
                inputClassName={input}
                labelClassName={label}
              />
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
                <RunVariablesHelp
                  onInsert={variable =>
                    setDraft(prev => ({ ...prev, instructions: `${prev.instructions}${variable}` }))
                  }
                />
              </div>
            </section>

            {!currentToolOptions && draft.appId && (
              <div
                className={
                  toolsFailed
                    ? 'flex flex-wrap items-center gap-3 rounded-lg border border-line bg-danger-subtle px-4 py-3 text-sm text-danger-strong'
                    : 'text-sm text-fg-muted'
                }
              >
                <p id="asg-tools-status" className={toolsFailed ? 'flex-1' : ''}>
                  {toolsFailed
                    ? t(
                        'admin.scheduledTasks.assigned.toolsFailed',
                        "The app's tools could not be loaded. Try again before you save."
                      )
                    : t('scheduledTasks.tools.loading', "Loading the app's tools…")}
                </p>
                {toolsFailed && (
                  <button
                    type="button"
                    onClick={retryTools}
                    className="rounded-lg border border-line-control bg-control px-3 py-1.5 text-sm font-medium text-fg"
                  >
                    {t('common.retry', 'Retry')}
                  </button>
                )}
              </div>
            )}

            {currentToolOptions && (
              <TaskToolsSection
                key={currentToolOptions.appId}
                options={currentToolOptions}
                selection={toolSelection}
                onChange={setToolSelection}
                legacy={toolsLegacy}
                startCollapsed={editing}
                className={card}
                description={t(
                  'admin.scheduledTasks.assigned.toolsHelp',
                  "A run can use only what is on here. It starts with the app's defaults. Each user's runs use their own connections; a run that would write asks that user for approval."
                )}
              />
            )}

            <TaskScopesSection
              integrations={scopeIntegrations}
              saved={draft.integrationScopes}
              onChange={setScope}
              className={card}
              labelClassName={label}
              inputClassName={input}
            />

            <TaskFilesSection
              taskId={editing ? assignmentId : null}
              staged={stagedSources}
              onStagedChange={setStagedSources}
              projectIds={draft.projectIds}
              onProjectIdsChange={projectIds => setField('projectIds', projectIds)}
              app={app}
              assigned
              api={scheduleAssignmentFilesApi}
              help={t(
                'admin.scheduledTasks.assigned.filesHelp',
                'What every run can read: files, texts, websites, pages and projects. Every user’s copy gets the same sources, and each user needs access to the projects; removing a source removes it for all.'
              )}
              className={card}
            />

            <section className={card}>
              <h2 className="text-base font-semibold text-fg">
                {t('scheduledTasks.fields.schedule', 'Schedule')}
              </h2>
              <ScheduleBuilder
                form={scheduleForm}
                onChange={setScheduleForm}
                staggerMinutes={limits.staggerMinutes}
              />
            </section>

            <TaskRunSettings
              draft={draft}
              onMemoryChange={setMemory}
              onChange={patch => setDraft(prev => ({ ...prev, ...patch }))}
              limits={limits}
              idPrefix="asg"
              notifyLabel={t('admin.scheduledTasks.assigned.notify', 'Tell the user')}
              memoryLabel={t(
                'admin.scheduledTasks.assigned.memory',
                'Remember between runs (each user keeps their own notes)'
              )}
              inputClassName={input}
              labelClassName={label}
              className={card}
            />
          </form>
        )}
      </div>
      <AdminSaveBar
        dirty={isDirty}
        saving={saving}
        onSave={() => formRef.current?.requestSubmit()}
        onDiscard={discard}
        saveLabel={
          editing
            ? t('common.save', 'Save')
            : t('admin.scheduledTasks.assigned.create', 'Set up for {{count}} users', {
                count: selected.length
              })
        }
      />
      <UnsavedChangesDialog blocker={blocker} />
    </div>
  );
}
