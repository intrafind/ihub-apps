// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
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
import ScheduleBuilder from '../components/ScheduleBuilder';
import TaskScopesSection from '../components/TaskScopesSection';
import TaskToolsSection from '../components/TaskToolsSection';
import TaskFilesSection, { taskFileErrorText } from '../components/TaskFilesSection';
import { uploadErrorCode } from '../../chat/utils/chatFileUpload';
import useIntegrationScopes from '../../chat/hooks/useIntegrationScopes';
import { useScheduledTaskLimits } from '../hooks/useScheduledTasksConfig';
import { errorMessage, fieldErrors, formToSchedule, scheduleToForm } from '../utils/taskFormat';
import { initialToolSelection, normalizeToolOptions, selectionToTask } from '../utils/taskTools';
import { SCHEDULED_PATH, scheduledTaskEditPath, scheduledTaskPath } from '../routes';

export { chatToolsToTask } from '../utils/taskTools';

const input =
  'block w-full rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-gray-100 focus:border-indigo-500 focus:ring-indigo-500';
const label = 'block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1';
const section =
  'bg-white dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 rounded-xl p-5 space-y-4';

const RUN_VARIABLES = [
  'run_time',
  'scheduled_time',
  'last_run_at',
  'last_successful_run_at',
  'run_number',
  'task_name'
];

function emptyDraft(defaultAppId) {
  return {
    name: '',
    description: '',
    instructions: '',
    appId: defaultAppId || '',
    modelId: '',
    variables: {},
    // `{ [integrationId]: scopeId }`: where the task's integrations search (#3057).
    integrationScopes: {},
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
  const [draft, setDraft] = useState(() => ({ ...emptyDraft(), ...incoming.draft }));
  const [scheduleForm, setScheduleForm] = useState(() =>
    scheduleToForm(incoming.draft?.schedule || emptyDraft().schedule, browserTimezone())
  );
  const [loading, setLoading] = useState(editing);
  // Files chosen while the task is created; they are attached once it exists.
  const [stagedFiles, setStagedFiles] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(() =>
    incoming.fileErrors?.length
      ? `${t(
          'scheduledTasks.files.someFailed',
          'The task was saved, but some files could not be attached:'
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
          appId: task.appId,
          modelId: task.modelId || '',
          variables: task.variables || {},
          integrationScopes: task.integrationScopes || {},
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
    if (!draft.appId && apps.length > 0) setDraft(prev => ({ ...prev, appId: apps[0].id }));
  }, [apps, draft.appId]);

  const app = useMemo(() => apps.find(a => a.id === draft.appId) || null, [apps, draft.appId]);

  useEffect(() => {
    if (!draft.appId) return undefined;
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
  }, [draft.appId, loading, toolsAttempt]);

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
  const currentToolOptions = toolOptions?.appId === draft.appId ? toolOptions : null;
  const toolsFailed = !currentToolOptions && toolsFailedFor === draft.appId;
  // A new task is not created without its tools: it would save no selection
  // at all. An existing task keeps what it has when they are missing, unless
  // it moves to another app: its tools are then checked against that app.
  const keepsSavedTools = editing && draft.appId === savedAppId;
  const toolsBlockSave = !currentToolOptions && !keepsSavedTools;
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
    setSaving(true);
    setError(null);
    setErrors({});
    const body = {
      name: draft.name,
      description: draft.description,
      instructions: draft.instructions,
      appId: draft.appId,
      modelId: draft.modelId || null,
      variables: draft.variables || {},
      // Always an explicit selection. Without the app's options (they could
      // not be loaded) the task keeps what it has.
      ...(currentToolOptions ? selectionToTask(currentToolOptions, toolSelection) : {}),
      // Without a list (it could not be loaded) the scopes go as they are,
      // for the server to check, rather than being dropped.
      integrationScopes: scopeIntegrations.length > 0 ? pickedScopes : draft.integrationScopes,
      notify: draft.notify,
      memory: { enabled: memoryOn },
      retention: {
        maxRuns: draft.retention?.maxRuns === '' ? null : Number(draft.retention?.maxRuns),
        maxAgeDays: draft.retention?.maxAgeDays === '' ? null : Number(draft.retention?.maxAgeDays)
      },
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
      // The files chosen for a new task go up now that it has an id. A file the
      // server refuses leaves the task saved: the editor opens on it so the
      // file can be attached again (or dropped).
      const failed = [];
      if (!editing) {
        for (const file of stagedFiles) {
          try {
            await uploadScheduledTaskFile(saved.id, file);
          } catch (uploadError) {
            failed.push(`${file.name}: ${taskFileErrorText(uploadErrorCode(uploadError), t)}`);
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

  return (
    <div className="min-h-full px-4 sm:px-6 py-8">
      <form className="max-w-3xl mx-auto space-y-6" onSubmit={handleSubmit} noValidate>
        <div>
          <Link
            to={editing ? scheduledTaskPath(taskId) : SCHEDULED_PATH}
            className="text-sm text-indigo-600 dark:text-indigo-400 hover:underline"
          >
            ← {t('scheduledTasks.backToTasks', 'Scheduled')}
          </Link>
          <h1 className="mt-2 text-2xl font-semibold text-gray-900 dark:text-gray-100">
            {editing
              ? t('scheduledTasks.editTitle', 'Edit scheduled task')
              : t('scheduledTasks.newTitle', 'New scheduled task')}
          </h1>
          <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
            {t(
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
              {t(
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

          {variableFields.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {variableFields.map(variable => {
                const id = `task-var-${variable.name}`;
                const value = draft.variables?.[variable.name] ?? '';
                const fieldLabel = getLocalizedContent(variable.label, language) || variable.name;
                return (
                  <div key={variable.name}>
                    <label htmlFor={id} className={label}>
                      {fieldLabel}
                      {variable.required ? ' *' : ''}
                    </label>
                    {variable.type === 'select' && Array.isArray(variable.predefinedValues) ? (
                      <select
                        id={id}
                        className={input}
                        value={value}
                        onChange={e => setVariable(variable.name, e.target.value)}
                      >
                        <option value="" />
                        {variable.predefinedValues.map(option => (
                          <option key={option.value} value={option.value}>
                            {getLocalizedContent(option.label, language) || option.value}
                          </option>
                        ))}
                      </select>
                    ) : variable.type === 'text' ? (
                      <textarea
                        id={id}
                        rows={3}
                        className={input}
                        value={value}
                        onChange={e => setVariable(variable.name, e.target.value)}
                      />
                    ) : (
                      <input
                        id={id}
                        type={
                          variable.type === 'number'
                            ? 'number'
                            : variable.type === 'date'
                              ? 'date'
                              : 'text'
                        }
                        className={input}
                        value={value}
                        onChange={e => setVariable(variable.name, e.target.value)}
                      />
                    )}
                    {errors[`variables.${variable.name}`] && (
                      <p className="mt-1 text-xs text-red-600">
                        {errors[`variables.${variable.name}`]}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div>
            <label htmlFor="task-instructions" className={label}>
              {t('scheduledTasks.fields.instructions', 'Instructions')}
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
            <details className="mt-2 text-xs text-gray-600 dark:text-gray-400">
              <summary className="cursor-pointer">
                {t('scheduledTasks.variablesHelp', 'Variables you can use')}
              </summary>
              <p className="mt-1">
                {t(
                  'scheduledTasks.variablesHelpText',
                  'Without "Remember between runs", runs do not see each other. To ask for "what changed since last time", use the time of the last run in the instructions:'
                )}
              </p>
              <ul className="mt-1 space-y-0.5 font-mono">
                {RUN_VARIABLES.map(name => (
                  <li key={name}>
                    <button
                      type="button"
                      className="hover:underline"
                      onClick={() => set({ instructions: `${draft.instructions}{{${name}}}` })}
                    >{`{{${name}}}`}</button>{' '}
                    <span className="font-sans">
                      — {t(`scheduledTasks.variables.${name}`, name)}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          </div>
        </section>

        {!currentToolOptions && draft.appId && (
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

        <TaskScopesSection
          integrations={scopeIntegrations}
          saved={draft.integrationScopes}
          onChange={setScope}
          error={errors.integrationScopes}
          className={section}
          labelClassName={label}
          inputClassName={input}
        />

        <TaskFilesSection
          taskId={editing ? taskId : null}
          staged={stagedFiles}
          onStagedChange={setStagedFiles}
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

        <section className={section}>
          <div>
            <label className="inline-flex items-center gap-2 text-sm font-medium text-gray-700 dark:text-gray-300">
              <input
                id="task-memory"
                type="checkbox"
                className="rounded border-gray-300 text-indigo-600"
                checked={memoryOn}
                disabled={!limits.memoryEnabled}
                aria-describedby="task-memory-help"
                onChange={e => setMemory(e.target.checked)}
              />
              {t('scheduledTasks.memory.label', 'Remember between runs')}
            </label>
            <p
              id="task-memory-help"
              className="mt-1 text-xs text-gray-600 dark:text-gray-400 sm:max-w-xl"
            >
              {t(
                'scheduledTasks.memory.help',
                'The task keeps notes and updates them after each run, so the next run knows what was already reported. You can read and edit the notes on the task page. A run can also look at earlier runs.'
              )}
            </p>
            {!limits.memoryEnabled && (
              <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
                {t(
                  'scheduledTasks.memory.platformOff',
                  'An administrator has switched notes off for all tasks. Your setting is kept but has no effect for now.'
                )}
              </p>
            )}
          </div>
          <div className="sm:w-1/2">
            <label htmlFor="task-notify" className={label}>
              {t('scheduledTasks.fields.notify', 'Notify me')}
            </label>
            <select
              id="task-notify"
              className={input}
              value={draft.notify}
              aria-describedby={memoryOn ? undefined : 'task-notify-hint'}
              onChange={e => set({ notify: e.target.value })}
            >
              <option value="always">{t('scheduledTasks.notify.always', 'After every run')}</option>
              <option value="failure">
                {t('scheduledTasks.notify.failure', 'Only when a run fails')}
              </option>
              <option value="changes" disabled={!memoryOn}>
                {t(
                  'scheduledTasks.notify.changes',
                  'Only when something changed (and on failures)'
                )}
              </option>
              <option value="never">{t('scheduledTasks.notify.never', 'Never')}</option>
            </select>
            {!memoryOn && (
              <p id="task-notify-hint" className="mt-1 text-xs text-gray-600 dark:text-gray-400">
                {t(
                  'scheduledTasks.memory.notifyNeedsMemory',
                  '"Only when something changed" needs "Remember between runs".'
                )}
              </p>
            )}
            {errors.notify && <p className="mt-1 text-xs text-red-600">{errors.notify}</p>}
          </div>
          <div className="sm:w-1/2">
            <label htmlFor="task-retention-runs" className={label}>
              {t('scheduledTasks.retention.maxRuns', 'Keep at most this many runs')}
            </label>
            <input
              id="task-retention-runs"
              type="number"
              min="1"
              max="10000"
              className={input}
              value={draft.retention?.maxRuns ?? ''}
              placeholder={
                limits.maxRunsPerTask > 0
                  ? t(
                      'scheduledTasks.retention.platformMax',
                      'Up to {{count}} (set by your administrator)',
                      { count: limits.maxRunsPerTask }
                    )
                  : t('scheduledTasks.retention.unlimited', 'No limit')
              }
              aria-describedby="task-retention-help"
              onChange={e => set({ retention: { ...draft.retention, maxRuns: e.target.value } })}
            />
            {errors['retention.maxRuns'] && (
              <p className="mt-1 text-xs text-red-600">{errors['retention.maxRuns']}</p>
            )}
          </div>
          <div className="sm:w-1/2">
            <label htmlFor="task-retention-days" className={label}>
              {t('scheduledTasks.retention.maxAgeDays', 'Delete runs older than (days)')}
            </label>
            <input
              id="task-retention-days"
              type="number"
              min="1"
              max="3650"
              className={input}
              value={draft.retention?.maxAgeDays ?? ''}
              placeholder={
                limits.runRetentionDays > 0
                  ? t(
                      'scheduledTasks.retention.platformDays',
                      'Up to {{count}} (set by your administrator)',
                      { count: limits.runRetentionDays }
                    )
                  : t('scheduledTasks.retention.unlimited', 'No limit')
              }
              aria-describedby="task-retention-help"
              onChange={e => set({ retention: { ...draft.retention, maxAgeDays: e.target.value } })}
            />
            {errors['retention.maxAgeDays'] && (
              <p className="mt-1 text-xs text-red-600">{errors['retention.maxAgeDays']}</p>
            )}
          </div>
          <p id="task-retention-help" className="w-full text-xs text-gray-600 dark:text-gray-400">
            {t(
              'scheduledTasks.retention.help',
              'Older runs and their chats are deleted automatically. Leave a field empty to use the default. Runs in progress are never deleted.'
            )}
          </p>
        </section>

        <div className="flex items-center justify-end gap-3">
          <Link
            to={editing ? scheduledTaskPath(taskId) : SCHEDULED_PATH}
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
