// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from '../../../shared/components/Modal';
import Button from '../../../shared/components/Button';
import Icon from '../../../shared/components/Icon';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import { fetchProject } from '../../../api/endpoints/projects';
import { useUsableProjects } from '../../projects/hooks/useProjects';
import { groupProjectOptions, projectNameFor } from '../utils/projectNodeConfig';

/** The labels of the project groups, as the project input names them. */
const GROUP_LABEL_KEYS = {
  mine: ['projects.list.filters.mine', 'Mine'],
  shared: ['projects.list.filters.shared', 'Shared with me'],
  apps: ['projects.list.filters.apps', 'From apps']
};

/** The documents of a project a run can read: ready ones, and stale ones that still read. */
const readable = item => item && (item.status === 'ready' || item.status === 'stale');

/**
 * The reference of a whole project, as a file input keeps it.
 *
 * @param {string} projectId
 * @param {string} name
 * @returns {{source: {kind: 'project', ref: {projectId: string}}, name: string}}
 */
export function wholeProjectEntry(projectId, name) {
  return { source: { kind: 'project', ref: { projectId } }, name };
}

/**
 * The reference of one document of a project.
 *
 * @param {string} projectId
 * @param {{id: string, name?: string}} item
 * @returns {{source: {kind: 'project-item', ref: {projectId: string, itemId: string}}, name: string}}
 */
export function projectItemEntry(projectId, item) {
  return {
    source: { kind: 'project-item', ref: { projectId, itemId: item.id } },
    name: item.name || item.id
  };
}

/**
 * "From a project": pick a project the person may use, then the whole project
 * or some of its documents. Nothing is read here: the run reads the documents
 * when it starts, with the rights of the person who starts it.
 *
 * @param {Object} props
 * @param {boolean} props.isOpen
 * @param {() => void} props.onClose
 * @param {(entries: Object[]) => void} props.onAdd - The references picked.
 * @returns {JSX.Element|null}
 */
function ProjectFilesDialog({ isOpen, onClose, onAdd }) {
  const { t, i18n } = useTranslation();
  const language = i18n?.language || 'en';
  const titleId = useId();
  const selectId = useId();
  const { projects, loading } = useUsableProjects();
  const groups = useMemo(() => groupProjectOptions(projects, language), [projects, language]);
  const [projectId, setProjectId] = useState('');
  const [project, setProject] = useState(null);
  const [loadingItems, setLoadingItems] = useState(false);
  const [error, setError] = useState(null);
  const [whole, setWhole] = useState(true);
  const [picked, setPicked] = useState(() => new Set());

  useEffect(() => {
    if (!projectId) return undefined;
    let active = true;
    // The loading state is set by the change handler; this only reads.
    fetchProject(projectId)
      .then(loaded => {
        if (!active) return;
        setProject(loaded);
        setLoadingItems(false);
      })
      .catch(() => {
        if (!active) return;
        setError(t('workflows.fileSources.project.loadFailed', 'The project could not be loaded.'));
        setLoadingItems(false);
      });
    return () => {
      active = false;
    };
  }, [projectId, t]);

  const choose = id => {
    setProjectId(id);
    setProject(null);
    setError(null);
    setPicked(new Set());
    setWhole(true);
    setLoadingItems(Boolean(id));
  };

  const items = (project?.items || []).filter(readable);
  const name = projectNameFor(projectId, projects, language);
  const canAdd = Boolean(projectId) && (whole || picked.size > 0);

  const toggle = itemId =>
    setPicked(current => {
      const next = new Set(current);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });

  const add = () => {
    if (!canAdd) return;
    onAdd(
      whole
        ? [wholeProjectEntry(projectId, name)]
        : items.filter(item => picked.has(item.id)).map(item => projectItemEntry(projectId, item))
    );
    onClose();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      labelledBy={titleId}
      maxWidthClassName="max-w-lg"
      surfaceClassName="bg-surface"
    >
      <div className="flex max-h-[80vh] flex-col" data-testid="project-files-dialog">
        <div className="border-b border-line px-5 py-4">
          <h2 id={titleId} className="text-lg font-semibold text-fg-strong">
            {t('workflows.fileSources.project.title', 'Files from a project')}
          </h2>
          <p className="mt-1 text-sm text-fg-muted">
            {t(
              'workflows.fileSources.project.hint',
              'The run reads the documents when it starts, with the rights of the person who starts it.'
            )}
          </p>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">
          <label htmlFor={selectId} className="block text-sm font-medium text-fg">
            {t('workflows.fileSources.project.pick', 'Project')}
          </label>
          {loading ? (
            <LoadingSpinner message={t('common.loading', 'Loading...')} />
          ) : (
            <select
              id={selectId}
              value={projectId}
              onChange={event => choose(event.target.value)}
              className="mt-1 w-full rounded-lg border border-line-control bg-surface px-3 py-2 text-sm text-fg focus:outline-hidden focus:ring-2 focus:ring-focus"
              data-testid="project-files-project"
            >
              <option value="">
                {t('workflows.fileSources.project.choose', 'Choose a project')}
              </option>
              {groups.map(group => (
                <optgroup key={group.group} label={t(...GROUP_LABEL_KEYS[group.group])}>
                  {group.options.map(option => (
                    <option key={option.id} value={option.id}>
                      {option.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          )}

          {projectId && (
            <fieldset className="mt-4">
              <legend className="sr-only">
                {t('workflows.fileSources.project.what', 'What the workflow reads')}
              </legend>
              <label className="flex items-start gap-2 text-sm text-fg">
                <input
                  type="radio"
                  name={`${selectId}-scope`}
                  checked={whole}
                  onChange={() => setWhole(true)}
                  className="mt-0.5"
                  data-testid="project-files-whole"
                />
                <span>
                  {t('workflows.fileSources.project.whole', 'The whole project')}
                  <span className="block text-xs text-fg-muted">
                    {t(
                      'workflows.fileSources.project.wholeHint',
                      'Every document it holds when the run starts.'
                    )}
                  </span>
                </span>
              </label>
              <label className="mt-2 flex items-start gap-2 text-sm text-fg">
                <input
                  type="radio"
                  name={`${selectId}-scope`}
                  checked={!whole}
                  onChange={() => setWhole(false)}
                  className="mt-0.5"
                  data-testid="project-files-some"
                />
                {t('workflows.fileSources.project.some', 'Some of its documents')}
              </label>
              {!whole && (
                <div className="mt-3 rounded-lg border border-line">
                  {loadingItems ? (
                    <div className="p-3">
                      <LoadingSpinner message={t('common.loading', 'Loading...')} />
                    </div>
                  ) : error ? (
                    <p className="p-3 text-sm text-danger">{error}</p>
                  ) : items.length === 0 ? (
                    <p className="p-3 text-sm text-fg-muted">
                      {t(
                        'workflows.fileSources.project.empty',
                        'This project holds no documents yet.'
                      )}
                    </p>
                  ) : (
                    <ul className="max-h-64 divide-y divide-line-subtle overflow-y-auto">
                      {items.map(item => (
                        <li key={item.id}>
                          <label className="flex items-center gap-2 px-3 py-2 text-sm text-fg hover:bg-surface-muted">
                            <input
                              type="checkbox"
                              checked={picked.has(item.id)}
                              onChange={() => toggle(item.id)}
                              data-testid="project-files-item"
                            />
                            <Icon
                              name="document-text"
                              className="h-4 w-4 shrink-0 text-fg-muted"
                              aria-hidden="true"
                            />
                            <span className="truncate">{item.name || item.id}</span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </fieldset>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
          <Button variant="secondary" onClick={onClose}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button
            variant="primary"
            onClick={add}
            disabled={!canAdd}
            data-testid="project-files-add"
          >
            {whole || picked.size === 0
              ? t('workflows.fileSources.project.add', 'Add')
              : t('workflows.fileSources.project.addCount', 'Add {{count}} documents', {
                  count: picked.size
                })}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

export default ProjectFilesDialog;
