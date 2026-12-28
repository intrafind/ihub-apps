// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import useApps from '../../../shared/hooks/useApps';
import {
  browserTimezone,
  createScheduledTask,
  fetchModels,
  fetchScheduledTask,
  fetchScheduledTaskAppTools,
  updateScheduledTask,
  uploadScheduledTaskFile
} from '../../../api';
import { getLocalizedContent } from '../../../utils/localizeContent';
import Icon from '../../../shared/components/Icon';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { isAgentId } from '../../../../../shared/agentDefinition.js';
import { agentPath } from '../../agents/utils/agentRoutes';
import { useAgentsAvailable } from '../../agents/hooks/useAgentsAvailable';
import ScheduleBuilder from '../components/ScheduleBuilder';
import TaskScopesSection from '../components/TaskScopesSection';
import TaskToolsSection from '../components/TaskToolsSection';
import TaskFilesSection from '../components/TaskFilesSection';
import { TaskAgentPicker, TaskTargetChoice } from '../components/TaskTarget';
import {
  RunVariablesHelp,
  TaskRunSettings,
  TaskVariableFields,
  retentionToTask
} from '../components/TaskFormParts';
import { uploadErrorCode } from '../../chat/utils/chatFileUpload';
import useIntegrationScopes from '../../chat/hooks/useIntegrationScopes';
import { useScheduledTaskLimits } from '../hooks/useScheduledTasksConfig';
import { errorMessage, fieldErrors, formToSchedule, scheduleToForm } from '../utils/taskFormat';
import { taskFileErrorText } from '../utils/taskSourceErrors';
import { initialToolSelection, normalizeToolOptions, selectionToTask } from '../utils/taskTools';
import { SCHEDULED_PATH, scheduledTaskEditPath, scheduledTaskPath } from '../routes';

export { chatToolsToTask } from '../utils/taskTools';

const input =
  'block w-full rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-gray-100 focus:border-indigo-500 focus:ring-indigo-500';
const label = 'block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1';
const section =
  'bg-white dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 rounded-xl p-5 space-y-4';

/**
 * What a draft runs. A message of an agent's chat hands over the agent's id
 * where a chat of an app has the app's.
 */
function draftTarget(draft, fromAgent) {
  const agentId = [fromAgent, draft?.agentId, draft?.appId].find(isAgentId) || '';
  return agentId ? { appId: '', agentId, modelId: '', variables: {}, integrationScopes: {} } : {};
}

function emptyDraft(defaultAppId) {
  return {
    name: '',
    description: '',
    instructions: '',
    // What every run starts: an app, or an agent (`agentId`).
    appId: defaultAppId || '',
    agentId: '',
    modelId: '',
    variables: {},
    // `{ [integrationId]: scopeId }`: where the task's integrations search (#3057).
    integrationScopes: {},
    // The projects every run reads.
    projectIds: [],
    notify: 'always',
    memory: { enabled: false },
    retention: { maxRuns: '', maxAgeDays: '' },
    schedule: { type: 'daily', time: '08:00', timezone: browserTimezone() }
  };
}

/**
 * Create or edit a scheduled task. A new task can arrive pre-filled — from
 * "Schedule this…" on a chat message or "Edit in form" on a confirmation
 * card — through the router state `{ draft, proposalId?, sourceChatId? }`.
 *
 * A task runs an app or an agent. A new one asks which, unless it comes from a
 * chat or from an agent's page (`?agent=`); a saved one keeps its kind.
 */
export default function TaskEditorPage() {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const language = i18n.language;
  const navigate = useNavigate();
  const location = useLocation();
  const { taskId } = useParams();
  const editing = Boolean(taskId);
  const { apps: allApps } = useApps();
  // Scheduled tasks run company apps only, never a personal app (design 7.5):
  // the server refuses one, so the picker does not offer it.
  const apps = useMemo(() => allApps.filter(a => a.ownership !== 'user'), [allApps]);
  const limits = useScheduledTaskLimits();

  const incoming = location.state || {};
  const [searchParams] = useSearchParams();
  const agentsAvailable = useAgentsAvailable();
  // The agent whose page the form was opened from.
  const fromAgent =
    !editing && isAgentId(searchParams.get('agent')) ? searchParams.get('agent') : '';
  const [draft, setDraft] = useState(() => ({
    ...emptyDraft(),
    ...incoming.draft,
    ...draftTarget(incoming.draft, fromAgent)
  }));
  const [runs, setRuns] = useState(() => (draft.agentId ? 'agent' : 'app'));
  const runsAgent = runs === 'agent';
  const [scheduleForm, setScheduleForm] = useState(() =>
    scheduleToForm(incoming.draft?.schedule || emptyDraft().schedule, browserTimezone())
  );
  const [loading, setLoading] = useState(editing);
  // Sources picked while the task is created; they are attached once it exists.
  const [stagedSources, setStagedSources] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(() =>
    incoming.fileErrors?.length
      ? `${t(
          'scheduledTasks.files.someFailed',
          'The task was saved, but some sources could not be added:'
        )} ${incoming.fileErrors.join('; ')}`
      : null
  );
  const [errors, setErrors] = useState({});
  const [models, setModels] = useState([]);
  // The app's tool options (`normalizeToolOptions`, plus the `appId` they
  // belong to); null while they load or when they could not be loaded.
  const [toolOptions, setToolOptions] = useState(null);
  // The app whose options could not be loaded (null: none failed), and a
  // counter that "Retry" bumps to load them again.
  const [toolsFailedFor, setToolsFailedFor] = useState(null);
  const [toolsAttempt, setToolsAttempt] = useState(0);
  // The app the saved task belongs to: moved to another app, it needs that
  // app's tools before it can be saved.
  const [savedAppId, setSavedAppId] = useState(null);
  // What the task may use: tool ids and the web search switch. Always saved
  // as an explicit selection.
  const [toolSelection, setToolSelection] = useState({ enabledTools: [], websearchEnabled: false });
  // The task followed the app's defaults until now (saved before tasks kept
  // their own selection).
  const [toolsLegacy, setToolsLegacy] = useState(false);
  // Where the selection starts from once the app's options are loaded (see
  // `initialToolSelection`): the saved task (set when it is loaded), the
  // draft of a chat ("Schedule this…", "Edit in form") or the user's own
  // defaults. "Schedule this…" hands over the chat's `enabledTools`: tool
  // references (`ifinder`, an MCP server id), not the tool ids a task
  // stores; the server resolves them against the app the chat used. Used
  // once; another app picked in the form starts from its defaults.
  const toolSourceRef = useRef(
    editing
      ? null
      : incoming.draft
        ? {
            kind: 'draft',
            appId: incoming.draft.appId,
            enabledTools: incoming.draft.enabledTools,
            websearchEnabled: incoming.draft.websearchEnabled
          }
        : { kind: 'new' }
  );
  // A task from a chat or a saved task shows its tools as a summary first; a
  // new task from scratch, or another app picked here, the full list.
  const toolsCollapsedRef = useRef(editing || Boolean(incoming.draft));

  useEffect(() => {
    if (!editing) return;
    let cancelled = false;
    fetchScheduledTask(taskId)
      .then(task => {
        if (cancelled) return;
        setSavedAppId(task.appId);
        setRuns(task.agentId ? 'agent' : 'app');
        toolSourceRef.current = {
          kind: 'task',
          appId: task.appId,
          enabledTools: task.enabledTools ?? null,
          websearchEnabled: task.websearchEnabled ?? null
        };
        setDraft({
          name: task.name,
          description: task.description || '',
          instructions: task.instructions,
          appId: task.appId || '',
          agentId: task.agentId || '',
          modelId: task.modelId || '',
          variables: task.variables || {},
          integrationScopes: task.integrationScopes || {},
          projectIds: task.projectIds || [],
          notify: task.notify || 'always',
          memory: { enabled: task.memory?.enabled === true },
          retention: {
            maxRuns: task.retention?.maxRuns ?? '',
            maxAgeDays: task.retention?.maxAgeDays ?? ''
          },
          schedule: task.schedule
        });
        setScheduleForm(scheduleToForm(task.schedule, browserTimezone()));
      })
      .catch(err => !cancelled && setError(errorMessage(err)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [editing, taskId]);

  // Default app: the first one the user may use.
  useEffect(() => {
    if (loading || runsAgent || draft.appId || apps.length === 0) return;
    setDraft(prev => ({ ...prev, appId: apps[0].id }));
  }, [apps, draft.appId, runsAgent, loading]);

  const app = useMemo(
    () => (runsAgent ? null : apps.find(a => a.id === draft.appId) || null),
    [apps, draft.appId, runsAgent]
  );

  useEffect(() => {
    if (!draft.appId || runsAgent) return undefined;
    // A saved task: wait until it is loaded (`loading`), so its own selection
    // is used.
    const source = toolSourceRef.current;
    if (!source) return undefined;
    const start = !source.appId || source.appId === draft.appId ? source : { kind: 'new' };
    const refs =
      start.kind === 'draft' && Array.isArray(start.enabledTools) ? start.enabledTools : null;
    let cancelled = false;
    fetchScheduledTaskAppTools(draft.appId, refs ? { select: refs } : {})
      .then(result => {
        if (cancelled) return;
        const options = normalizeToolOptions(result);
        const initial = initialToolSelection(options, start);
        toolSourceRef.current = { kind: 'new' };
        setToolOptions({ ...options, appId: draft.appId });
        setToolSelection({
          enabledTools: initial.enabledTools,
          websearchEnabled: initial.websearchEnabled
        });
        setToolsLegacy(initial.legacy);
      })
      .catch(() => {
        if (cancelled) return;
        setToolOptions(null);
        setToolsFailedFor(draft.appId);
      });
    return () => {
      cancelled = true;
    };
  }, [draft.appId, runsAgent, loading, toolsAttempt]);

  useEffect(() => {
    let cancelled = false;
    fetchModels()
      .then(list => !cancelled && setModels(Array.isArray(list) ? list : []))
      .catch(() => !cancelled && setModels([]));
    return () => {
      cancelled = true;
    };
  }, []);

  const appModels = useMemo(() => {
    if (!app || app.disallowModelSelection) return [];
    const allowed = Array.isArray(app.allowedModels) && app.allowedModels.length > 0;
    return models.filter(model => !allowed || app.allowedModels.includes(model.id));
  }, [app, models]);

  // The options of the app the form shows; another app's while it loads.
  const currentToolOptions = !runsAgent && toolOptions?.appId === draft.appId ? toolOptions : null;
  const toolsFailed = !runsAgent && !currentToolOptions && toolsFailedFor === draft.appId;
  // A new task is not created without its tools: it would save no selection
  // at all. An existing task keeps what it has when they are missing, unless
  // it moves to another app: its tools are then checked against that app.
  const keepsSavedTools = editing && draft.appId === savedAppId;
  const toolsBlockSave = !runsAgent && !currentToolOptions && !keepsSavedTools;
  const toolsFailedText = keepsSavedTools
    ? t(
        'scheduledTasks.tools.loadFailedEdit',
        "The app's tools could not be loaded. Try again to see or change them; if you save now, the task keeps its tools."
      )
    : editing
      ? t(
          'scheduledTasks.tools.loadFailedMoved',
          "The app's tools could not be loaded. Try again before you save the task."
        )
      : t(
          'scheduledTasks.tools.loadFailed',
          "The app's tools could not be loaded. Try again before you create the task."
        );
  const retryTools = () => {
    setToolsFailedFor(null);
    setToolsAttempt(attempt => attempt + 1);
  };

  useEffect(() => {
    if (toolsFailed && !editing) announce(toolsFailedText);
  }, [toolsFailed, editing, announce, toolsFailedText]);
  const memoryOn = draft.memory?.enabled === true;

  const set = patch => setDraft(prev => ({ ...prev, ...patch }));

  // The scopes the app's integrations offer for the task's app and model, as
  // the chat lists them (`GET /api/integrations/scopes`); `pickedScopes` is
  // what the task saves.
  const {
    integrations: scopeIntegrations,
    scopes: pickedScopes,
    setScope
  } = useIntegrationScopes({
    app,
    modelId: draft.modelId || undefined,
    language,
    selected: draft.integrationScopes,
    onChange: integrationScopes => set({ integrationScopes })
  });
  // "Only when something changed" needs the notes, so notify falls back to "After
  // every run" when they are switched off.
  const setMemory = enabled =>
    setDraft(prev => ({
      ...prev,
      memory: { enabled },
      notify: !enabled && prev.notify === 'changes' ? 'always' : prev.notify
    }));
  const setVariable = (name, value) =>
    setDraft(prev => ({ ...prev, variables: { ...prev.variables, [name]: value } }));

  async function handleSubmit(event) {
    event.preventDefault();
    if (toolsBlockSave) return;
    setError(null);
    setErrors({});
    if (runsAgent && !draft.agentId) {
      setErrors({ agentId: t('scheduledTasks.agent.required') });
      announce(t('scheduledTasks.agent.required'));
      document.getElementById('task-agent')?.focus();
      return;
    }
    setSaving(true);
    const body = {
      name: draft.name,
      description: draft.description,
      instructions: draft.instructions,
      ...(runsAgent
        ? // The agent brings its own model, tools and settings.
          { agentId: draft.agentId }
        : {
            appId: draft.appId,
            modelId: draft.modelId || null,
            variables: draft.variables || {},
            // Always an explicit selection. Without the app's options (they could
            // not be loaded) the task keeps what it has.
            ...(currentToolOptions ? selectionToTask(currentToolOptions, toolSelection) : {}),
            // Without a list (it could not be loaded) the scopes go as they are,
            // for the server to check, rather than being dropped.
            integrationScopes: scopeIntegrations.length > 0 ? pickedScopes : draft.integrationScopes
          }),
      projectIds: draft.projectIds?.length ? draft.projectIds : null,
      notify: draft.notify,
      memory: { enabled: memoryOn },
      retention: retentionToTask(draft.retention),
      schedule: formToSchedule(scheduleForm)
    };
    try {
      const saved = editing
        ? await updateScheduledTask(taskId, body)
        : await createScheduledTask({
            ...body,
            ...(incoming.proposalId ? { proposalId: incoming.proposalId } : {}),
            ...(incoming.sourceChatId ? { sourceChatId: incoming.sourceChatId } : {})
          });
      // The sources of a new task go up now that it has an id. One the server
      // refuses leaves the task saved: the editor opens on it so the source can
      // be added again (or dropped).
      const failed = [];
      if (!editing) {
        for (const source of stagedSources) {
          try {
            await uploadScheduledTaskFile(saved.id, source.payload);
          } catch (uploadError) {
            failed.push(`${source.name}: ${taskFileErrorText(uploadErrorCode(uploadError), t)}`);
          }
        }
      }
      if (failed.length > 0) {
        navigate(scheduledTaskEditPath(saved.id), { replace: true, state: { fileErrors: failed } });
        return;
      }
      navigate(scheduledTaskPath(saved.id), { replace: true });
    } catch (err) {
      setErrors(fieldErrors(err));
      setError(errorMessage(err, t('scheduledTasks.errors.save', 'The task could not be saved')));
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="min-h-full px-6 py-10">
        <p className="max-w-3xl mx-auto text-gray-500">{t('common.loading', 'Loading…')}</p>
      </div>
    );
  }

  const variableFields = Array.isArray(app?.variables) ? app.variables : [];
  const backTo = editing
    ? scheduledTaskPath(taskId)
    : fromAgent
      ? agentPath(fromAgent, 'scheduled')
      : SCHEDULED_PATH;

  return (
    <div className="min-h-full px-4 sm:px-6 py-8">
      <form className="max-w-3xl mx-auto space-y-6" onSubmit={handleSubmit} noValidate>
        <div>
          <Link
            to={backTo}
            className="text-sm text-indigo-600 dark:text-indigo-400 hover:underline"
          >
            ←{' '}
            {fromAgent
              ? t('scheduledTasks.agent.back')
              : t('scheduledTasks.backToTasks', 'Scheduled')}
          </Link>
          <h1 className="mt-2 text-2xl font-semibold text-gray-900 dark:text-gray-100">
            {editing
              ? t('scheduledTasks.editTitle', 'Edit scheduled task')
              : t('scheduledTasks.newTitle', 'New scheduled task')}
          </h1>
          <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
            {runsAgent
              ? t('scheduledTasks.agent.editorIntro')
              : t(
                  'scheduledTasks.editorIntro',
                  'The instructions are sent to the app on every run, as you, with the tools and integrations you pick. Each run becomes its own chat.'
                )}
          </p>
        </div>

        {!editing && incoming.draft && (
          <div className="flex items-start gap-3 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm text-indigo-950 dark:border-indigo-800 dark:bg-indigo-900/30 dark:text-indigo-100">
            <Icon
              name="check-circle"
              size="md"
              aria-hidden="true"
              className="shrink-0 text-indigo-600 dark:text-indigo-400"
            />
            <p>
              {runsAgent
                ? t('scheduledTasks.agent.copiedFromChat')
                : t(
                    'scheduledTasks.tools.copiedFromChat',
                    'Copied from your chat: the instructions, the app, and the tools that were on.'
                  )}
            </p>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 dark:bg-red-900/20 dark:border-red-800 px-4 py-3 text-sm text-red-700 dark:text-red-300"
          >
            {error}
          </div>
        )}

        <section className={section}>
          <div>
            <label htmlFor="task-name" className={label}>
              {t('scheduledTasks.fields.name', 'Name')}
            </label>
            <input
              id="task-name"
              className={input}
              maxLength={120}
              required
              value={draft.name}
              onChange={e => set({ name: e.target.value })}
            />
            {errors.name && <p className="mt-1 text-xs text-red-600">{errors.name}</p>}
          </div>
          <div>
            <label htmlFor="task-description" className={label}>
              {t('scheduledTasks.fields.description', 'Description (optional)')}
            </label>
            <input
              id="task-description"
              className={input}
              maxLength={1000}
              value={draft.description}
              onChange={e => set({ description: e.target.value })}
            />
          </div>
        </section>

        <section className={section}>
          {!editing && !incoming.draft && !fromAgent && agentsAvailable && (
            <TaskTargetChoice value={runs} onChange={setRuns} />
          )}
          {runsAgent ? (
            <TaskAgentPicker
              value={draft.agentId}
              onChange={agentId => {
                set({ agentId });
                setErrors(prev => ({ ...prev, agentId: undefined }));
              }}
              error={errors.agentId}
            />
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="task-app" className={label}>
                  {t('scheduledTasks.fields.app', 'App')}
                </label>
                <select
                  id="task-app"
                  className={input}
                  value={draft.appId}
                  onChange={e => {
                    // Another app: its tools start from the user's defaults for it.
                    toolSourceRef.current = { kind: 'new' };
                    toolsCollapsedRef.current = false;
                    // A failure of an earlier load does not stand for the new one.
                    setToolsFailedFor(null);
                    set({
                      appId: e.target.value,
                      integrationScopes: {},
                      modelId: '',
                      variables: {}
                    });
                  }}
                >
                  {!app && draft.appId && <option value={draft.appId}>{draft.appId}</option>}
                  {apps.map(a => (
                    <option key={a.id} value={a.id}>
                      {getLocalizedContent(a.name, language) || a.id}
                    </option>
                  ))}
                </select>
                {errors.appId && <p className="mt-1 text-xs text-red-600">{errors.appId}</p>}
              </div>
              {appModels.length > 0 && (
                <div>
                  <label htmlFor="task-model" className={label}>
                    {t('scheduledTasks.fields.model', 'Model')}
                  </label>
                  <select
                    id="task-model"
                    className={input}
                    value={draft.modelId}
                    onChange={e => set({ modelId: e.target.value })}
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
                  {errors.modelId && <p className="mt-1 text-xs text-red-600">{errors.modelId}</p>}
                </div>
              )}
            </div>
          )}

          <TaskVariableFields
            variables={variableFields}
            values={draft.variables}
            onChange={setVariable}
            errors={errors}
            inputClassName={input}
            labelClassName={label}
          />

          <div>
            <label htmlFor="task-instructions" className={label}>
              {runsAgent
                ? t('scheduledTasks.agent.instructions')
                : t('scheduledTasks.fields.instructions', 'Instructions')}
            </label>
            <textarea
              id="task-instructions"
              rows={6}
              className={input}
              maxLength={limits.maxInstructionLength}
              value={draft.instructions}
              onChange={e => set({ instructions: e.target.value })}
            />
            {errors.instructions && (
              <p className="mt-1 text-xs text-red-600">{errors.instructions}</p>
            )}
            <RunVariablesHelp onInsert={v => set({ instructions: `${draft.instructions}${v}` })} />
          </div>
        </section>

        {!runsAgent && !currentToolOptions && draft.appId && (
          <div
            className={
              toolsFailed
                ? 'flex flex-wrap items-center gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300'
                : 'text-sm text-gray-600 dark:text-gray-400'
            }
          >
            <p id="task-tools-status" className={toolsFailed ? 'flex-1' : ''}>
              {toolsFailed
                ? toolsFailedText
                : t('scheduledTasks.tools.loading', "Loading the app's tools…")}
            </p>
            {toolsFailed && (
              <button
                type="button"
                onClick={retryTools}
                className="rounded-lg border border-red-300 bg-white px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50 dark:border-red-700 dark:bg-gray-800 dark:text-red-300 dark:hover:bg-gray-700"
              >
                {t('common.retry', 'Retry')}
              </button>
            )}
            {toolsFailed && (errors.enabledTools || errors.websearchEnabled) && (
              <p className="basis-full text-xs">{errors.enabledTools || errors.websearchEnabled}</p>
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
            startCollapsed={toolsCollapsedRef.current}
            error={errors.enabledTools || errors.websearchEnabled}
            className={section}
          />
        )}

        {!runsAgent && (
          <TaskScopesSection
            integrations={scopeIntegrations}
            saved={draft.integrationScopes}
            onChange={setScope}
            error={errors.integrationScopes}
            className={section}
            labelClassName={label}
            inputClassName={input}
          />
        )}

        <TaskFilesSection
          taskId={editing ? taskId : null}
          staged={stagedSources}
          onStagedChange={setStagedSources}
          projectIds={draft.projectIds}
          onProjectIdsChange={projectIds => set({ projectIds })}
          projectsError={errors.projectIds}
          app={app}
          className={section}
        />

        <section className={section}>
          <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">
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
          onChange={set}
          limits={limits}
          errors={errors}
          inputClassName={input}
          labelClassName={label}
          className={section}
        />

        <div className="flex items-center justify-end gap-3">
          <Link
            to={backTo}
            className="px-4 py-2 rounded-lg text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800"
          >
            {t('common.cancel', 'Cancel')}
          </Link>
          <button
            type="submit"
            disabled={saving || toolsBlockSave}
            aria-describedby={toolsBlockSave && draft.appId ? 'task-tools-status' : undefined}
            className="px-4 py-2 rounded-lg text-sm font-medium bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-60"
          >
            {saving
              ? t('common.saving', 'Saving…')
              : editing
                ? t('common.save', 'Save')
                : t('scheduledTasks.create', 'Create task')}
          </button>
        </div>
      </form>
    </div>
  );
}
