// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { usePlatformConfig } from '../../../shared/contexts/PlatformConfigContext';
import { fetchProject, scheduledTaskFilesApi } from '../../../api';
import { formatBytes } from '../../chat/utils/artifactFiles';
import { uploadedFileBadge, uploadedStorageState } from '../../chat/utils/uploadedFiles';
import { useProjectsAvailability, useProjectsConfig } from '../../projects/hooks/useProjects';
import { kindIcon, localizedText, PROJECT_ITEM_KIND } from '../../projects/utils/projectItems';
import { projectDisplayName } from '../../projects/utils/projectView';
import TaskSourceDialog from './TaskSourceDialog';

const NO_IDS = Object.freeze([]);

/**
 * The names of a task's projects: a string, or null for a project the viewer
 * cannot open (any more). An id that is still loading is missing.
 *
 * @param {string[]} ids
 * @param {boolean} enabled - Projects are on.
 * @param {string} language
 * @returns {[Record<string, string|null>, (project: Object) => void]} The names, and how to
 *   add a project that is known already.
 */
function useProjectNames(ids, enabled, language) {
  const [projects, setProjects] = useState({});
  const askedRef = useRef(new Set());
  const know = useCallback((id, project) => setProjects(prev => ({ ...prev, [id]: project })), []);
  useEffect(() => {
    if (!enabled) return;
    for (const id of ids) {
      if (askedRef.current.has(id)) continue;
      askedRef.current.add(id);
      fetchProject(id)
        .then(project => know(id, project))
        .catch(() => know(id, null));
    }
  }, [ids, enabled, know]);
  const remember = useCallback(
    project => {
      askedRef.current.add(project.id);
      know(project.id, project);
    },
    [know]
  );
  const names = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(projects).map(([id, project]) => [
          id,
          project && projectDisplayName(project, language)
        ])
      ),
    [projects, language]
  );
  return [names, remember];
}

/** One row of the list of sources. */
function SourceRow({ row }) {
  const { t } = useTranslation();
  return (
    <li className="flex items-center gap-3 px-3 py-2">
      {row.badge ? (
        <span className="rounded bg-gray-200 dark:bg-gray-600 px-1 text-xs font-semibold text-gray-700 dark:text-gray-100">
          {row.badge}
        </span>
      ) : (
        <Icon
          name={kindIcon(row.kind)}
          size="sm"
          aria-hidden="true"
          className="shrink-0 text-gray-500 dark:text-gray-400"
        />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-fg">{row.name}</span>
        <span className="block text-xs text-fg-tertiary break-words">{row.detail}</span>
      </span>
      <button
        type="button"
        onClick={row.onRemove}
        className="shrink-0 p-1 text-fg-muted hover:text-danger"
        aria-label={t('scheduledTasks.files.remove', 'Remove {{name}}', { name: row.name })}
      >
        <Icon name="trash" size="sm" />
      </button>
    </li>
  );
}

/**
 * The sources of a scheduled task: what every run can read besides its
 * instructions. They are added in the dialog the projects use for their items
 * (`TaskSourceDialog`): files, texts, websites, iHub pages, documents of
 * connected systems, documents of projects, and whole projects.
 *
 * - **Files** (everything but whole projects) are stored with the task; one that
 *   came from another place is read again before every run when the user wants
 *   it. On a saved task they are stored at once; while the task is being created
 *   they are held in `staged` and the page uploads them once the task exists.
 * - **Whole projects** are part of the task itself (`projectIds`): the page
 *   saves them with it.
 *
 * @param {Object} props
 * @param {string|null} props.taskId - The saved task, or null while it is created.
 * @param {import('../utils/taskSources').TaskSourceEntry[]} [props.staged] - Sources of a task
 *   that does not exist yet.
 * @param {(update: (entries: Object[]) => Object[]) => void} [props.onStagedChange] - A state
 *   setter: it gets a function of the previous list.
 * @param {string[]} [props.projectIds] - The projects the task works with.
 * @param {(ids: string[]) => void} [props.onProjectIdsChange]
 * @param {string} [props.projectsError] - Why the server refused the projects.
 * @param {Object|null} [props.app] - The task's app: it may take no projects.
 * @param {string} [props.className] - Section classes of the editor.
 * @param {{list: Function, upload: Function, remove: Function}} [props.api] - Where the
 *   files live; the user's own task by default, `scheduleAssignmentFilesApi` (with an
 *   assignment id as `taskId`) for a task an administrator sets up for users.
 * @param {boolean} [props.assigned=false] - An administrator sets the task up for users: only
 *   sources that are not read with one person's account.
 * @param {string} [props.help] - Replaces the help text under the title.
 */
export default function TaskFilesSection({
  taskId,
  staged = NO_IDS,
  onStagedChange,
  projectIds = NO_IDS,
  onProjectIdsChange,
  projectsError,
  app = null,
  className = '',
  api = scheduledTaskFilesApi,
  assigned = false,
  help
}) {
  const { t, i18n } = useTranslation();
  const language = i18n?.language || 'en';
  const announce = useAnnounce();
  const titleId = useId();
  const { platformConfig } = usePlatformConfig();
  const { projectsEnabled } = useProjectsAvailability();
  const { config: projectsConfig, loading: projectsLoading } = useProjectsConfig({
    withoutUserProjects: true
  });
  const uploads = platformConfig?.uploads;
  const filesOn = uploads?.enabled !== false;
  const [items, setItems] = useState([]);
  const [status, setStatus] = useState(taskId ? 'loading' : 'ready');
  const [error, setError] = useState(null);
  const [adding, setAdding] = useState(false);
  // On a saved task files change at once, but its projects with "Save".
  const [projectsChanged, setProjectsChanged] = useState(false);
  const [projectNames, rememberProject] = useProjectNames(projectIds, projectsEnabled, language);

  const load = useCallback(async () => {
    if (!taskId || !filesOn) return;
    try {
      const result = await api.list(taskId);
      setItems(Array.isArray(result?.items) ? result.items : []);
      setStatus('ready');
    } catch {
      setStatus('error');
    }
  }, [api, taskId, filesOn]);

  useEffect(() => {
    load();
  }, [load]);

  const add = useCallback(
    async entry => {
      if (!taskId) {
        onStagedChange?.(previous => [...previous, entry]);
        return { id: entry.key, name: entry.name };
      }
      const result = await api.upload(taskId, entry.payload);
      const file = result?.file ?? result;
      return { ...file, name: file?.name || entry.name };
    },
    [api, taskId, onStagedChange]
  );

  const addProject = useCallback(
    project => {
      rememberProject(project);
      setProjectsChanged(true);
      onProjectIdsChange?.([...projectIds, project.id]);
      announce(
        t('scheduledTasks.sources.added', '{{name}} added', {
          name: projectDisplayName(project, language)
        })
      );
    },
    [rememberProject, onProjectIdsChange, projectIds, announce, t, language]
  );

  // What the task has, as the dialog compares it with what it offers.
  const sources = useMemo(
    () =>
      taskId
        ? items
            .filter(item => item.source)
            .map(item => ({ id: item.id, kind: item.source.kind, ref: item.source.ref }))
        : staged
            .filter(entry => entry.ref)
            .map(entry => ({ id: entry.key, kind: entry.kind, ref: entry.ref })),
    [taskId, items, staged]
  );

  if (!filesOn && !projectsEnabled) return null;

  const remove = async file => {
    setError(null);
    try {
      await api.remove(taskId, file.id);
      await load();
    } catch {
      setError(t('scheduledTasks.files.deleteFailed', 'The file could not be removed.'));
    }
  };

  /** Where a source comes from: a website's address, else the name of its kind. */
  const originOf = (kind, ref) => {
    if (kind === 'url') return ref?.url || null;
    if (kind === 'text') return t('scheduledTasks.sources.text', 'Text');
    if (kind === PROJECT_ITEM_KIND) {
      return t('scheduledTasks.sources.fromProject', 'From a project');
    }
    const entry = (projectsConfig?.kinds || []).find(candidate => candidate.id === kind);
    return kind !== 'upload' && entry ? localizedText(entry.name, language) : null;
  };
  const refreshText = on =>
    on ? t('scheduledTasks.sources.refreshed', 'read again before every run') : null;
  const joined = parts => parts.filter(Boolean).join(' · ');

  const fileRows = taskId
    ? items.map(item => ({
        key: item.id,
        name: item.name,
        badge: uploadedFileBadge(item),
        detail: joined([
          originOf(item.source?.kind, item.source?.ref),
          refreshText(item.source?.refreshOnRun === true),
          formatBytes(item.bytes),
          uploadedStorageState(item) === 'original'
            ? t('scheduledTasks.files.original', 'Original saved')
            : t('scheduledTasks.files.textOnly', 'Text only'),
          item.canUseAsTemplate ? t('scheduledTasks.files.template', 'usable as a template') : null
        ]),
        onRemove: () => remove(item)
      }))
    : staged.map(entry => ({
        key: entry.key,
        name: entry.name,
        kind: entry.kind,
        badge: entry.kind === 'upload' ? uploadedFileBadge(entry) : null,
        detail: joined([
          originOf(entry.kind, entry.ref),
          refreshText(entry.refreshOnRun),
          Number.isFinite(entry.size) ? formatBytes(entry.size) : null
        ]),
        onRemove: () => onStagedChange?.(previous => previous.filter(other => other !== entry))
      }));

  const projectRows = projectIds.map(id => ({
    key: `project-${id}`,
    name:
      projectNames[id] ??
      (projectNames[id] === null || !projectsEnabled
        ? t('scheduledTasks.sources.projectUnavailable', 'A project you cannot open')
        : t('common.loading', 'Loading…')),
    kind: PROJECT_ITEM_KIND,
    detail: t(
      'scheduledTasks.sources.projectDetail',
      'Whole project · every run reads the documents it holds then'
    ),
    onRemove: () => {
      setProjectsChanged(true);
      onProjectIdsChange?.(projectIds.filter(other => other !== id));
    }
  }));
  const rows = [...projectRows, ...fileRows];

  return (
    <section
      className={className}
      data-testid="task-files-section"
      aria-labelledby={titleId}
      aria-describedby={projectsError ? `${titleId}-error` : undefined}
    >
      <div className="flex flex-wrap items-start justify-between gap-3 sm:flex-nowrap">
        <div>
          <h2 id={titleId} className="text-base font-semibold text-fg">
            {t('scheduledTasks.sources.title', 'Sources')}
          </h2>
          <p className="mt-1 text-xs text-fg-tertiary sm:max-w-xl">
            {help ||
              t(
                'scheduledTasks.sources.help',
                'What every run can read: files, texts, websites, documents of connected systems, and projects. They stay until you remove them or delete the task.'
              )}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setError(null);
            setAdding(true);
          }}
          disabled={projectsLoading && !projectsConfig}
          data-testid="task-sources-add"
          className="shrink-0 inline-flex items-center gap-1.5 rounded-md border border-gray-300 dark:border-gray-600 px-3 py-1.5 text-sm font-medium text-gray-800 dark:text-gray-100 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-50"
        >
          <Icon name="plus" size="sm" />
          {t('scheduledTasks.sources.add', 'Add source')}
        </button>
      </div>

      {status === 'loading' && filesOn && (
        <output className="block text-sm text-gray-500">{t('common.loading', 'Loading…')}</output>
      )}
      {status === 'error' && (
        <p className="text-sm text-danger" role="alert">
          {t('scheduledTasks.files.loadFailed', 'The attached files could not be loaded.')}
        </p>
      )}
      {error && (
        <p className="text-sm text-danger" role="alert" data-testid="task-files-error">
          {error}
        </p>
      )}
      {projectsError && (
        <p id={`${titleId}-error`} className="text-xs text-danger">
          {projectsError}
        </p>
      )}
      {rows.length > 0 && (
        <ul className="divide-y divide-gray-200 dark:divide-gray-700 rounded-md border border-gray-200 dark:border-gray-700">
          {rows.map(row => (
            <SourceRow key={row.key} row={row} />
          ))}
        </ul>
      )}
      {!taskId && staged.length > 0 && (
        <p className="text-xs text-fg-tertiary">
          {t(
            'scheduledTasks.sources.stagedHint',
            'The sources are read and stored when you save the task.'
          )}
        </p>
      )}
      {taskId && projectsChanged && (
        <p className="text-xs text-fg-tertiary">
          {t(
            'scheduledTasks.sources.projectsHint',
            'Save the task to keep the changes to its projects.'
          )}
        </p>
      )}
      {adding && (
        <TaskSourceDialog
          taskId={taskId}
          onClose={() => setAdding(false)}
          onAdd={add}
          onAdded={item => {
            load();
            if (item?.name) {
              announce(t('scheduledTasks.sources.added', '{{name}} added', { name: item.name }));
            }
          }}
          sources={sources}
          projectIds={projectIds}
          onAddProject={addProject}
          app={app}
          config={projectsEnabled ? projectsConfig : null}
          uploads={uploads}
          assigned={assigned}
        />
      )}
    </section>
  );
}
