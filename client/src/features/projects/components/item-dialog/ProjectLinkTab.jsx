// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { linkSourceProjects, linkableItems } from '../../utils/projectItems';
import Icon from '../../../../shared/components/Icon';
import { projectDisplayName } from '../../utils/projectView';
import ProjectItemStatus from '../ProjectItemStatus';
import { ProjectPickerPanel } from '../ProjectPicker';
import CheckableList from './CheckableList';
import { itemDialogTexts } from './dialogTexts';
import { HINT_CLASS, LABEL_CLASS, PRIMARY_BUTTON, SECONDARY_BUTTON } from './dialogStyles';

/**
 * Whether the whole project or single documents of it are added.
 *
 * @param {{value: 'all'|'documents', onChange: Function, blocked: string|null, disabled: boolean}} props -
 *   `blocked`: why the whole project cannot be added.
 */
function WholeProjectChoice({ value, onChange, blocked, disabled }) {
  const { t } = useTranslation();
  const hintId = useId();
  const row = (id, label, props = {}) => (
    <label className="flex items-center gap-2 text-sm text-admin-fg dark:text-admin-fg-dark">
      <input
        type="radio"
        name="project-item-whole"
        checked={value === id}
        onChange={() => onChange(id)}
        disabled={disabled}
        className="h-4 w-4 text-indigo-600 border-gray-300 focus:ring-indigo-500"
        {...props}
      />
      {label}
    </label>
  );
  return (
    <fieldset className="space-y-2">
      <legend className={LABEL_CLASS}>{t('scheduledTasks.sources.use', 'Use')}</legend>
      <div>
        {row('all', t('scheduledTasks.sources.wholeProject', 'The whole project'), {
          'aria-describedby': hintId,
          disabled: disabled || Boolean(blocked)
        })}
        <p id={hintId} className={`${HINT_CLASS} pl-6`}>
          {blocked ||
            t(
              'scheduledTasks.sources.wholeProjectHint',
              'Every run works with the documents the project holds then.'
            )}
        </p>
      </div>
      {row('documents', t('scheduledTasks.sources.singleDocuments', 'Single documents'))}
    </fieldset>
  );
}

/**
 * The "From another project" tab of the "Add item" dialog: pick a project
 * the viewer may use (searched in a list, however many there are), tick its
 * documents, and add each as a link
 * (`kind: 'project-item'`). Nothing is copied: chats read the original, with
 * the reading user's own access to its project.
 *
 * @param {Object} props
 * @param {string} props.projectId - The project the links go into.
 * @param {Object|null} props.project - That project, to mark documents it links already.
 * @param {Object} props.api - See `AddProjectItemDialog`; uses `fetchLinkSources`,
 *   `fetchLinkSource`, `addItem` and `errorMessage`.
 * @param {(item: Object) => void} props.onAdded
 * @param {() => void} props.onClose - Closes the dialog without asking (after an add).
 * @param {() => void} [props.requestClose] - What Cancel calls: closes the dialog
 *   through its dirty guard (`ItemDialogTabLayoutProps`); defaults to `onClose`.
 * @param {(busy: boolean) => void} [props.onBusyChange] - `true` while documents are added.
 * @param {'project'|'task'} [props.variant='project'] - See `AddProjectItemDialog`. For a
 *   scheduled task the tab offers every project the viewer may use, and with
 *   `api.wholeProject` (`{ add(project), blockedBy(project), only? }`) also the project
 *   itself; `only` leaves out its documents.
 * @returns {JSX.Element}
 */
function ProjectLinkTab({
  projectId,
  project,
  api,
  onAdded,
  onClose,
  requestClose = onClose,
  onBusyChange,
  variant = 'project'
}) {
  const { t, i18n } = useTranslation();
  const forTask = variant === 'task';
  const texts = itemDialogTexts(t, variant);
  const language = i18n?.language || 'en';
  const [projects, setProjects] = useState(null);
  const [sourceId, setSourceId] = useState('');
  const [focusPicker, setFocusPicker] = useState(false);
  // A pick replaces the list (and its focused search) with the picked
  // project: the focus goes to its "Change" button rather than to the page.
  const changeRef = useRef(null);
  useEffect(() => {
    if (sourceId) changeRef.current?.focus();
  }, [sourceId]);
  const [source, setSource] = useState(null);
  const [picked, setPicked] = useState(() => new Set());
  const [pinned, setPinned] = useState(forTask);
  const [use, setUse] = useState('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    let active = true;
    api
      .fetchLinkSources()
      .then(list => active && setProjects(linkSourceProjects(list, projectId, { shared: forTask })))
      .catch(err => {
        if (!active) return;
        setProjects([]);
        setError(api.errorMessage(err));
      });
    return () => {
      active = false;
    };
  }, [api, projectId, forTask]);

  const { wholeProject } = api;
  const documentsOffered = !wholeProject?.only;

  useEffect(() => {
    if (!sourceId || !documentsOffered) return undefined;
    let active = true;
    api
      .fetchLinkSource(sourceId)
      .then(loaded => active && setSource(loaded))
      .catch(err => active && setError(api.errorMessage(err)));
    return () => {
      active = false;
    };
  }, [api, sourceId, documentsOffered]);

  const items = useMemo(
    () =>
      source && source.id === sourceId
        ? linkableItems(source, project)
            .filter(({ item }) => !api.canLinkItem || api.canLinkItem(item))
            .map(entry =>
              !entry.linked && api.hasLinkedItem?.(sourceId, entry.item, project?.items || [])
                ? { ...entry, linked: true }
                : entry
            )
        : [],
    [source, sourceId, project, api]
  );

  // Where a project came from, under its name.
  const describe = candidate =>
    candidate.ownership !== 'admin'
      ? candidate.permissions?.isOwner || !candidate.owner?.name
        ? ''
        : t('projects.catalog.byOwner', 'By {{name}}', { name: candidate.owner.name })
      : candidate.published === true
        ? t('projects.addItem.linkPublishedDetail', 'Published for everyone')
        : t('projects.addItem.linkFromAppsDetail', 'Comes with one of your apps');
  const sourceProject = (sourceId && projects?.find(entry => entry.id === sourceId)) || null;
  const blocked = (sourceProject && wholeProject?.blockedBy(sourceProject)) || null;
  // The whole project unless it cannot be added and its documents can.
  const adding =
    wholeProject && (!documentsOffered || (use === 'all' && !blocked)) ? 'all' : 'documents';
  const showDocuments = documentsOffered && (!wholeProject || adding === 'documents');

  const choose = id => {
    // "Change" goes back to the list: focus its search.
    setFocusPicker(!id);
    setSourceId(id);
    setSource(null);
    setPicked(new Set());
    setUse('all');
    setError(null);
  };

  const toggle = itemId =>
    setPicked(previous => {
      const next = new Set(previous);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });

  const handleAdd = async () => {
    if (adding === 'all') {
      wholeProject.add(sourceProject);
      onClose();
      return;
    }
    if (picked.size === 0 || busy) return;
    setBusy(true);
    onBusyChange?.(true);
    setError(null);
    const failures = [];
    let added = 0;
    try {
      for (const entry of items.filter(candidate => picked.has(candidate.item.id))) {
        try {
          onAdded(
            await api.addItem(
              projectId,
              api.linkedItemBody?.(sourceId, entry.item, { pinned }) ?? {
                kind: 'project-item',
                ref: { projectId: sourceId, itemId: entry.item.id },
                pinned
              }
            )
          );
          added += 1;
        } catch (err) {
          failures.push(`${entry.item.name}: ${api.errorMessage(err)}`);
        }
      }
    } finally {
      setBusy(false);
      onBusyChange?.(false);
    }
    if (failures.length === 0) {
      onClose();
      return;
    }
    setError(failures.join('\n'));
    if (added > 0) setPicked(new Set());
  };

  const option = (
    <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
      <input
        type="checkbox"
        checked={pinned}
        onChange={e => setPinned(e.target.checked)}
        disabled={busy}
        className="h-4 w-4 accent-primary border-line-control rounded-sm focus:ring-focus"
      />
      {texts.option}
    </label>
  );

  if (projects === null) {
    return (
      <p className="px-6 py-4 text-sm text-gray-500 dark:text-gray-400">
        {t('common.loading', 'Loading...')}
      </p>
    );
  }

  return (
    <>
      <div className="px-6 py-4 space-y-3 overflow-y-auto">
        <p className="text-xs text-gray-500 dark:text-gray-400">{texts.linkHint}</p>
        {projects.length === 0 ? (
          <p className="text-sm text-gray-600 dark:text-gray-400">{texts.linkNoProjects}</p>
        ) : (
          <div className="space-y-2">
            <span id="project-item-link-source-label" className={LABEL_CLASS}>
              {t('projects.addItem.linkProject', 'Project')}
            </span>
            {sourceProject ? (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <div
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-gray-300 dark:border-gray-600 px-3 py-2"
                  aria-labelledby="project-item-link-source-label"
                  role="group"
                >
                  <Icon name="folder" size="sm" className="flex-none text-indigo-500" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-gray-900 dark:text-gray-100">
                      {projectDisplayName(sourceProject, language)}
                    </span>
                    {describe(sourceProject) && (
                      <span className="block truncate text-xs text-gray-500 dark:text-gray-400">
                        {describe(sourceProject)}
                      </span>
                    )}
                  </span>
                  <button
                    ref={changeRef}
                    type="button"
                    onClick={() => choose('')}
                    disabled={busy}
                    className="flex-none text-sm font-medium text-indigo-600 dark:text-indigo-400 hover:underline disabled:opacity-50"
                  >
                    {t('projects.addItem.linkChangeProject', 'Change')}
                  </button>
                </div>
                {!forTask && option}
              </div>
            ) : (
              <ProjectPickerPanel
                projects={projects}
                selectedIds={[]}
                onPick={choose}
                describe={describe}
                label={t('projects.addItem.linkChooseProject', 'Choose a project…')}
                disabled={busy}
                focusOnMount={focusPicker}
              />
            )}
          </div>
        )}
        {sourceProject && wholeProject && documentsOffered && (
          <WholeProjectChoice value={adding} onChange={setUse} blocked={blocked} disabled={busy} />
        )}
        {sourceProject && wholeProject && !documentsOffered && blocked && (
          <p className="text-sm text-gray-600 dark:text-gray-400">{blocked}</p>
        )}
        {showDocuments && sourceId && !source && !error && (
          <p className="text-sm text-gray-500 dark:text-gray-400">
            {t('common.loading', 'Loading...')}
          </p>
        )}
        {showDocuments && source && source.id === sourceId && items.length === 0 && (
          <p className="text-sm text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
            {texts.linkNoItems}
          </p>
        )}
        {showDocuments && items.length > 0 && (
          <fieldset>
            <legend className={LABEL_CLASS}>
              {t('projects.addItem.linkDocuments', 'Documents')}
            </legend>
            <CheckableList
              rows={items.map(({ item, linked, unavailable }) => ({
                key: item.id,
                checked: linked || picked.has(item.id),
                onToggle: () => toggle(item.id),
                // A link whose original this viewer cannot read is refused
                // by the server: no use offering it.
                disabled: linked || unavailable || busy,
                muted: linked || unavailable,
                content: (
                  <span className="block truncate text-gray-900 dark:text-gray-100">
                    {item.name}
                  </span>
                ),
                // An unavailable link says why through its item state ("No
                // access", "Source removed").
                status: linked ? texts.linkAlready : undefined,
                badge: linked ? undefined : <ProjectItemStatus item={item} />
              }))}
            />
          </fieldset>
        )}
        {/* Beside the project it would leave a phone no room for the project's name. */}
        {forTask && showDocuments && items.length > 0 && option}
        {error && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400 whitespace-pre-line">
            {error}
          </p>
        )}
      </div>
      <div className="px-6 py-4 border-t border-gray-200 dark:border-gray-700 flex justify-end gap-2">
        <button type="button" onClick={requestClose} className={SECONDARY_BUTTON}>
          {t('common.cancel', 'Cancel')}
        </button>
        <button
          type="button"
          onClick={handleAdd}
          disabled={
            busy || (adding === 'all' ? !sourceProject || Boolean(blocked) : picked.size === 0)
          }
          className={PRIMARY_BUTTON}
        >
          {adding === 'all'
            ? t('scheduledTasks.sources.submitProject', 'Add project')
            : picked.size > 0
              ? texts.linkSubmit(picked.size)
              : texts.linkSubmitNone}
        </button>
      </div>
    </>
  );
}

export default ProjectLinkTab;
